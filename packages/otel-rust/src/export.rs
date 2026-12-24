//! The queue and the thread that posts it to the collector.

use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use reqwest::header::{CONTENT_TYPE, HeaderValue};
use tokio::sync::{mpsc, oneshot};
use tokio::time::{Instant, timeout, timeout_at};

use crate::span::{RequestSpan, encode_batch};

/// Queued spans before new ones are dropped: at most about 1 MiB.
const QUEUE_CAPACITY: usize = 2048;
const MAX_BATCH: usize = 256;
/// How long a span may wait for others to share its request.
const BATCH_DELAY: Duration = Duration::from_secs(2);
const EXPORT_TIMEOUT: Duration = Duration::from_secs(5);
/// At most one warning about lost spans in this time.
const DROP_WARNING_INTERVAL: Duration = Duration::from_secs(60);

enum Message {
    Span(RequestSpan),
    /// Answered once every span queued before it was exported or dropped.
    Flush(oneshot::Sender<()>),
}

pub(crate) struct Exporter {
    queue: mpsc::Sender<Message>,
    dropped: Arc<AtomicU64>,
}

impl Exporter {
    pub(crate) fn start(endpoint: &str, service_name: &str) -> Result<Self, String> {
        let url = traces_url(endpoint)?;
        let client = reqwest::Client::builder()
            .timeout(EXPORT_TIMEOUT)
            // Spans go to the configured collector and nowhere else.
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|err| format!("failed building the OTLP client: {err:?}"))?;
        let (queue, receiver) = mpsc::channel(QUEUE_CAPACITY);
        let dropped = Arc::new(AtomicU64::new(0));
        let worker = Worker {
            receiver,
            client,
            url,
            service_name: service_name.to_owned(),
            dropped: Arc::clone(&dropped),
            failing: false,
            drop_warnings: DropWarnings::default(),
        };
        // Detached: process exit ends it, whatever the collector is doing.
        std::thread::Builder::new()
            .name("otel-export".to_owned())
            .spawn(move || worker.run_on_this_thread())
            .map_err(|err| format!("failed starting the export thread: {err}"))?;
        Ok(Self { queue, dropped })
    }

    /// Never waits.
    pub(crate) fn submit(&self, span: RequestSpan) {
        if self.queue.try_send(Message::Span(span)).is_err() {
            self.dropped.fetch_add(1, Ordering::Relaxed);
        }
    }

    pub(crate) fn dropped(&self) -> u64 {
        self.dropped.load(Ordering::Relaxed)
    }

    /// Whether the queue was emptied within `limit`.
    pub(crate) async fn flush(&self, limit: Duration) -> bool {
        let (done, flushed) = oneshot::channel();
        timeout(limit, async {
            self.queue.send(Message::Flush(done)).await.is_ok() && flushed.await.is_ok()
        })
        .await
        .unwrap_or(false)
    }
}

/// `OTEL_EXPORTER_OTLP_ENDPOINT` is a base URL; the signal path is appended.
/// The error does not repeat the value, which could hold credentials.
fn traces_url(endpoint: &str) -> Result<reqwest::Url, String> {
    let url = reqwest::Url::parse(&format!("{}/v1/traces", endpoint.trim_end_matches('/')))
        .map_err(|err| format!("invalid OTLP endpoint: {err}"))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("invalid OTLP endpoint: the scheme must be http or https".to_owned());
    }
    Ok(url)
}

struct Worker {
    receiver: mpsc::Receiver<Message>,
    client: reqwest::Client,
    url: reqwest::Url,
    service_name: String,
    dropped: Arc<AtomicU64>,
    failing: bool,
    drop_warnings: DropWarnings,
}

/// Limits warnings about lost spans, so a long outage does not fill the log.
#[derive(Default)]
struct DropWarnings {
    reported: u64,
    last: Option<Instant>,
}

impl DropWarnings {
    /// The spans lost since the last warning, when it is time for another.
    fn due(&mut self, dropped: u64, now: Instant) -> Option<u64> {
        let recent = self
            .last
            .is_some_and(|last| now.duration_since(last) < DROP_WARNING_INTERVAL);
        if recent || dropped == self.reported {
            return None;
        }
        self.last = Some(now);
        Some(dropped - std::mem::replace(&mut self.reported, dropped))
    }
}

impl Worker {
    /// The runtime is built here, on its own thread, because dropping one
    /// inside the server's runtime panics. Without it the queue closes and
    /// every span counts as dropped.
    fn run_on_this_thread(self) {
        match tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
        {
            Ok(runtime) => runtime.block_on(self.run()),
            Err(err) => tracing::error!(error = %err, "request tracing is disabled"),
        }
    }

    async fn run(mut self) {
        while let Some(message) = self.receiver.recv().await {
            let mut batch = Vec::new();
            let flush = match message {
                Message::Flush(done) => Some(done),
                Message::Span(span) => {
                    batch.push(span);
                    self.fill(&mut batch).await
                }
            };
            if !batch.is_empty() {
                self.export(&batch).await;
            }
            if let Some(done) = flush {
                // The waiter may have timed out and gone.
                let _ = done.send(());
            }
        }
    }

    /// Collects spans until the batch is full, old enough, or being flushed.
    async fn fill(&mut self, batch: &mut Vec<RequestSpan>) -> Option<oneshot::Sender<()>> {
        let deadline = Instant::now() + BATCH_DELAY;
        while batch.len() < MAX_BATCH {
            match timeout_at(deadline, self.receiver.recv()).await {
                Ok(Some(Message::Span(span))) => batch.push(span),
                Ok(Some(Message::Flush(done))) => return Some(done),
                Ok(None) | Err(_) => break,
            }
        }
        None
    }

    /// A failed batch is dropped, never retried.
    async fn export(&mut self, batch: &[RequestSpan]) {
        let failure = self.post(batch).await.err();
        if failure.is_some() {
            let count = u64::try_from(batch.len()).unwrap_or(u64::MAX);
            self.dropped.fetch_add(count, Ordering::Relaxed);
        }
        let total = self.dropped.load(Ordering::Relaxed);
        if let Some(dropped_spans) = self.drop_warnings.due(total, Instant::now()) {
            let reason = failure
                .as_deref()
                .unwrap_or("a full queue or an earlier failed export");
            tracing::warn!(dropped_spans, total, reason, "dropping request spans");
            self.failing |= failure.is_some();
        }
        if failure.is_none() && std::mem::take(&mut self.failing) {
            tracing::info!(total, "span export recovered");
        }
    }

    async fn post(&self, batch: &[RequestSpan]) -> Result<(), String> {
        let response = self
            .client
            .post(self.url.clone())
            .header(CONTENT_TYPE, HeaderValue::from_static("application/json"))
            .body(encode_batch(&self.service_name, batch))
            .send()
            .await
            .map_err(|err| err.without_url().to_string())?;
        // An unfollowed redirect is not an error to reqwest, but it lost the batch.
        if response.status().is_success() {
            Ok(())
        } else {
            Err(format!("the collector answered {}", response.status()))
        }
    }
}

#[cfg(test)]
mod tests {
    use tokio::time::Instant;

    use super::{DROP_WARNING_INTERVAL, DropWarnings, traces_url};

    #[test]
    fn warns_about_new_drops_once_per_interval() {
        let mut warnings = DropWarnings::default();
        let start = Instant::now();
        assert_eq!(warnings.due(0, start), None);
        assert_eq!(warnings.due(3, start), Some(3));
        assert_eq!(warnings.due(500, start + DROP_WARNING_INTERVAL / 2), None);
        // Still failing a minute later: the drops in between are reported.
        assert_eq!(warnings.due(900, start + DROP_WARNING_INTERVAL), Some(897));
        assert_eq!(warnings.due(900, start + DROP_WARNING_INTERVAL * 3), None);
    }

    #[test]
    fn appends_the_signal_path_and_rejects_unusable_endpoints() {
        for endpoint in ["http://collector:4318", "http://collector:4318/"] {
            assert_eq!(
                traces_url(endpoint).map(String::from),
                Ok("http://collector:4318/v1/traces".to_owned())
            );
        }
        assert!(traces_url("collector:4318").is_err());
        assert!(traces_url("").is_err());
    }
}
