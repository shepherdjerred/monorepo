//! Copies a proxied body for the archive while it streams to the client.

use super::observer::{ResponseFacts, ResponseObserver};
use crate::body_scan::json_memory::{structure_bytes, unparsed};
use axum::body::Bytes;
use flate2::read::GzDecoder;
use futures_util::Stream;
use serde_json::{Value, json};
use std::io::Read;
use std::pin::Pin;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::task::{Context, Poll};
use tokio::sync::oneshot;

/// Largest response body archived. Accounting reads the whole stream regardless.
const MAX_TEE_BYTES: usize = 2 * 1024 * 1024;
const MAX_ARCHIVED_EVENTS: usize = 256;
/// Most structure archived. A real response has a tenth of it.
const MAX_ARCHIVED_STRUCTURE_BYTES: usize = 8 * 1024 * 1024;
const MAX_DECOMPRESSED_BYTES: usize = 8 * 1024 * 1024;

/// How much of a response is archived, which can change while the response arrives.
#[derive(Clone)]
pub(super) struct ArchiveLimit(Arc<AtomicUsize>);

impl Default for ArchiveLimit {
    fn default() -> Self {
        Self(Arc::new(AtomicUsize::new(MAX_TEE_BYTES)))
    }
}

impl ArchiveLimit {
    pub(super) fn lower_to(&self, bytes: usize) {
        self.0.fetch_min(bytes, Ordering::Relaxed);
    }

    fn bytes(&self) -> usize {
        self.0.load(Ordering::Relaxed)
    }
}

#[derive(Default)]
pub(super) struct TeeCapture {
    bytes: Vec<u8>,
    truncated: bool,
    pub(super) facts: ResponseFacts,
}

impl TeeCapture {
    /// The captured body as JSON for the archive.
    pub(super) fn archived_body(
        &self,
        content_type: Option<&str>,
        content_encoding: Option<&str>,
    ) -> Value {
        let decoded = decode_body_bytes(&self.bytes, content_encoding);
        body_to_json(&decoded, content_type, self.truncated)
    }
}

pub(super) struct TeeStream<S> {
    inner: Pin<Box<S>>,
    observer: ResponseObserver,
    buf: Vec<u8>,
    truncated: bool,
    limit: ArchiveLimit,
    expired: Pin<Box<dyn Future<Output = ()> + Send>>,
    tx: Option<oneshot::Sender<TeeCapture>>,
}

impl<S> TeeStream<S> {
    /// Keep up to `limit` for the archive. The stream breaks off once `expired` is over.
    pub(super) fn new(
        inner: S,
        observer: ResponseObserver,
        tx: oneshot::Sender<TeeCapture>,
        limit: ArchiveLimit,
        expired: impl Future<Output = ()> + Send + 'static,
    ) -> Self {
        Self {
            inner: Box::pin(inner),
            observer,
            buf: Vec::new(),
            truncated: false,
            limit,
            expired: Box::pin(expired),
            tx: Some(tx),
        }
    }

    fn flush_capture(&mut self) {
        if let Some(tx) = self.tx.take() {
            let capture = TeeCapture {
                bytes: std::mem::take(&mut self.buf),
                truncated: self.truncated,
                facts: self.observer.finish(),
            };
            let _ = tx.send(capture);
        }
    }
}

impl<S> Drop for TeeStream<S> {
    fn drop(&mut self) {
        self.flush_capture();
    }
}

impl<S> Stream for TeeStream<S>
where
    S: Stream<Item = Result<Bytes, reqwest::Error>>,
{
    type Item = Result<Bytes, std::io::Error>;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        if self.tx.is_some() && self.expired.as_mut().poll(cx).is_ready() {
            self.flush_capture();
            return Poll::Ready(Some(Err(std::io::Error::other("the gateway is stopping"))));
        }
        match self.inner.as_mut().poll_next(cx) {
            Poll::Pending => Poll::Pending,
            Poll::Ready(Some(Ok(chunk))) => {
                self.observer.observe(&chunk);
                let limit = self.limit.bytes();
                if self.buf.len() > limit {
                    self.buf.truncate(limit);
                    self.buf.shrink_to_fit();
                }
                if self.buf.len() < limit {
                    let remaining = limit - self.buf.len();
                    let take_len = chunk.len().min(remaining);
                    self.buf.extend_from_slice(&chunk[..take_len]);
                    if take_len < chunk.len() {
                        self.truncated = true;
                    }
                } else {
                    self.truncated = true;
                }
                Poll::Ready(Some(Ok(chunk)))
            }
            Poll::Ready(Some(Err(err))) => {
                self.flush_capture();
                Poll::Ready(Some(Err(std::io::Error::other(err))))
            }
            Poll::Ready(None) => {
                self.flush_capture();
                Poll::Ready(None)
            }
        }
    }
}

fn decode_body_bytes(raw: &[u8], content_encoding: Option<&str>) -> Vec<u8> {
    let is_gzip = content_encoding.is_some_and(|enc| enc.to_ascii_lowercase().contains("gzip"));
    if !is_gzip {
        return raw.to_vec();
    }

    let mut decoder = GzDecoder::new(raw);
    let mut out = Vec::new();
    let mut buf = [0_u8; 8192];
    loop {
        match decoder.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                let remaining = MAX_DECOMPRESSED_BYTES.saturating_sub(out.len());
                if remaining == 0 {
                    break;
                }
                let take = n.min(remaining);
                out.extend_from_slice(&buf[..take]);
                if take < n {
                    break;
                }
            }
            Err(_) => return raw.to_vec(),
        }
    }
    out
}

fn body_to_json(bytes: &[u8], content_type: Option<&str>, truncated: bool) -> Value {
    let text = String::from_utf8_lossy(bytes);
    let looks_like_sse = content_type
        .is_some_and(|ct| ct.to_ascii_lowercase().contains("text/event-stream"))
        || text.lines().any(|line| line.starts_with("data:"));
    if looks_like_sse {
        let mut structure = 0;
        let events: Vec<Value> = text
            .lines()
            .filter_map(|line| line.trim().strip_prefix("data:"))
            .take_while(|event| {
                structure += structure_bytes(event.as_bytes());
                structure <= MAX_ARCHIVED_STRUCTURE_BYTES
            })
            .filter_map(|event| serde_json::from_str(event).ok())
            .take(MAX_ARCHIVED_EVENTS)
            .collect();
        return json!({ "sse": true, "truncated": truncated, "events": events });
    }
    if structure_bytes(bytes) > MAX_ARCHIVED_STRUCTURE_BYTES {
        return unparsed(bytes);
    }
    serde_json::from_slice(bytes)
        .unwrap_or_else(|_| json!({ "truncated": truncated, "raw_bytes": bytes.len() }))
}
