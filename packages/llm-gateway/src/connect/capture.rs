//! Copies intercepted bodies for the provider parsers while they stream past.

use crate::body_scan::{AccountingFields, BodyScanner};
use crate::parsers::ParsedExchange;
use crate::types::body_cut::BodyCut;
use bytes::Bytes;
use chrono::{DateTime, Utc};
use flate2::write::GzDecoder;
use hyper::body::{Body, Frame, Incoming, SizeHint};
use std::collections::HashMap;
use std::io::{self, Write};
use std::pin::Pin;
use std::sync::{Arc, Mutex, PoisonError};
use std::task::{Context, Poll};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

const GZIP_MAGIC: u8 = 0x1f;
/// Text held for all bodies that are being captured or wait to be parsed.
const CAPTURE_BUDGET_BYTES: usize = 64 * 1024 * 1024;
const SMALLEST_BUFFER_BYTES: usize = 4 * 1024;

#[derive(Clone)]
pub(super) struct CaptureBudget(Arc<Semaphore>);

impl Default for CaptureBudget {
    fn default() -> Self {
        Self::new(CAPTURE_BUDGET_BYTES)
    }
}

impl CaptureBudget {
    pub(super) fn new(bytes: usize) -> Self {
        Self(Arc::new(Semaphore::new(bytes / 1024)))
    }

    /// Room for `bytes` more, or `None` at once if there is none.
    pub(super) fn hold(&self, bytes: usize) -> Option<OwnedSemaphorePermit> {
        let kib = u32::try_from(bytes.div_ceil(1024)).ok()?;
        Arc::clone(&self.0).try_acquire_many_owned(kib).ok()
    }
}

/// A captured body, which counts towards the budget until it is dropped.
#[derive(Default)]
pub(super) struct Captured {
    pub(super) bytes: Vec<u8>,
    held: Option<OwnedSemaphorePermit>,
    pub(super) cut: Option<BodyCut>,
    /// When the first event of a stream that carries output was read.
    pub(super) first_output_at: Option<DateTime<Utc>>,
}

impl Captured {
    /// Give the turn this response answered its time to first token.
    pub(super) fn set_ttft(&self, parsed: &mut ParsedExchange, started_at: DateTime<Utc>) {
        if let (Some(turn), Some(at)) = (&mut parsed.turn, self.first_output_at) {
            turn.ttft_ms = u64::try_from((at - started_at).num_milliseconds()).ok();
        }
    }
}

/// The start of a decoded body, and the accounting fields of whatever follows it.
///
/// Usage usually comes last, so it would be lost if a long body were only cut off.
struct Digest {
    start: Captured,
    max_bytes: usize,
    budget: CaptureBudget,
    /// Set once something was left out.
    cut: Option<BodyCut>,
    /// `None` for a compression this gateway cannot read.
    scanner: Option<BodyScanner>,
    later: AccountingFields,
}

impl Digest {
    fn read(&mut self, bytes: &[u8]) {
        let (kept, rest) = bytes.split_at(self.room_for(bytes.len()));
        self.start.bytes.extend_from_slice(kept);
        self.scan(kept);
        if !rest.is_empty() {
            self.cut.get_or_insert(BodyCut::TooLong);
            self.scan(rest);
        }
    }

    /// How many of `wanted` bytes can be kept, after growing the buffer if the budget allows.
    fn room_for(&mut self, wanted: usize) -> usize {
        let (length, capacity) = (self.start.bytes.len(), self.start.bytes.capacity());
        let needed = length.saturating_add(wanted).min(self.max_bytes);
        if needed > capacity {
            let grown = needed
                .max(capacity * 2)
                .max(SMALLEST_BUFFER_BYTES)
                .min(self.max_bytes);
            if let Some(more) = self.budget.hold(grown - capacity) {
                self.start.bytes.reserve_exact(grown - length);
                match &mut self.start.held {
                    Some(held) => held.merge(more),
                    held => *held = Some(more),
                }
            } else {
                // What is kept has to be a whole start, so nothing is added later either.
                self.max_bytes = capacity;
                self.cut = Some(BodyCut::CaptureFull);
            }
        }
        wanted.min(self.max_bytes.saturating_sub(length))
    }

    fn scan(&mut self, bytes: &[u8]) {
        let (truncated, later) = (self.cut.is_some(), &mut self.later);
        let first_output_at = &mut self.start.first_output_at;
        if let Some(scanner) = &mut self.scanner {
            scanner.feed(bytes, &mut |document, is_event| {
                if first_output_at.is_none()
                    && (is_event || document.in_chunk_array)
                    && document.has_output()
                {
                    *first_output_at = Some(Utc::now());
                }
                if truncated {
                    later.keep(document);
                }
            });
        }
    }

    /// Whether a later chunk could still hold the first output of a stream.
    fn awaits_output(&self) -> bool {
        self.start.first_output_at.is_none() && self.scanner.is_some()
    }

    /// The whole body, or its start followed by the accounting fields of the rest.
    fn finish(&mut self) -> Captured {
        let mut body = std::mem::take(&mut self.start);
        body.cut = self.cut;
        let Some(scanner) = self.scanner.as_mut().filter(|_| self.cut.is_some()) else {
            return body;
        };
        let mut later = std::mem::take(&mut self.later);
        scanner.finish(&mut |document, _| later.keep(document));
        if later.is_empty() {
            return body;
        }
        if scanner.is_stream() {
            let events = later.into_events();
            let extra = events
                .len()
                .saturating_sub(body.bytes.capacity() - body.bytes.len());
            if extra > 0
                && let Some(more) = self.budget.hold(extra)
            {
                match &mut body.held {
                    Some(held) => held.merge(more),
                    held => *held = Some(more),
                }
            }
            body.bytes.reserve_exact(events.len());
            body.bytes.extend_from_slice(&events);
            return body;
        }
        // Half a JSON document cannot be read, so its tiny accounting fields replace it.
        // Drop the larger start buffer first so its permits return before holding the replacement.
        let first_output_at = body.first_output_at;
        drop(body);
        let bytes = later.into_document();
        let held = self.budget.hold(bytes.len());
        Captured {
            bytes,
            held,
            cut: self.cut,
            first_output_at,
        }
    }
}

impl Write for Digest {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.read(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

enum Reader {
    /// The host's format is unknown, so nothing is kept.
    Off,
    /// No bytes yet. Gzip is recognized by its first byte, whatever the headers said.
    Waiting(Digest),
    Plain(Digest),
    Gzip(Box<GzDecoder<Digest>>),
}

/// A decoded copy of one body.
pub(super) struct BodyCapture(Reader);

impl BodyCapture {
    pub(super) fn off() -> Shared {
        Arc::new(Mutex::new(Self(Reader::Off)))
    }

    pub(super) fn new(
        headers: &HashMap<String, String>,
        max_bytes: usize,
        budget: &CaptureBudget,
    ) -> Shared {
        let content_type = headers.get("content-type").map(|v| v.to_ascii_lowercase());
        let encoding = headers
            .get("content-encoding")
            .map(|v| v.to_ascii_lowercase());
        let encoding = encoding.as_deref().unwrap_or_default();
        let readable = matches!(encoding, "" | "identity") || encoding.contains("gzip");
        let digest = Digest {
            start: Captured::default(),
            max_bytes,
            budget: budget.clone(),
            cut: None,
            scanner: readable
                .then(|| BodyScanner::new(content_type.as_deref().unwrap_or_default())),
            later: AccountingFields::default(),
        };
        let reader = if encoding.contains("gzip") {
            Reader::Waiting(digest)
        } else {
            Reader::Plain(digest)
        };
        Arc::new(Mutex::new(Self(reader)))
    }

    pub(super) fn read(&mut self, bytes: &[u8]) {
        let Some(first) = bytes.first() else {
            return;
        };
        self.0 = match std::mem::replace(&mut self.0, Reader::Off) {
            Reader::Waiting(digest) if *first == GZIP_MAGIC => {
                Reader::Gzip(Box::new(GzDecoder::new(digest)))
            }
            Reader::Waiting(digest) => Reader::Plain(digest),
            reader => reader,
        };
        match &mut self.0 {
            Reader::Off | Reader::Waiting(_) => {}
            Reader::Plain(digest) => digest.read(bytes),
            Reader::Gzip(decoder) => {
                // The decoder holds back the end of each chunk, which would make output look late.
                // After invalid data it refuses more, and keeps what it had.
                let read = decoder.write_all(bytes).and_then(|()| {
                    if decoder.get_ref().awaits_output() {
                        decoder.flush()?;
                    }
                    Ok(())
                });
                if let Err(err) = read {
                    tracing::debug!(error = %err, "intercepted body has invalid gzip");
                }
            }
        }
    }

    /// Heap this capture has in use, besides the decompressor's fixed buffers.
    #[cfg(test)]
    pub(super) fn heap_bytes(&self) -> usize {
        let digest = match &self.0 {
            Reader::Off => return 0,
            Reader::Waiting(digest) | Reader::Plain(digest) => digest,
            Reader::Gzip(decoder) => decoder.get_ref(),
        };
        digest.start.bytes.capacity()
            + digest.scanner.as_ref().map_or(0, BodyScanner::heap_bytes)
            + digest.later.heap_bytes()
    }

    pub(super) fn finish(&mut self) -> Captured {
        match &mut self.0 {
            Reader::Off => Captured::default(),
            Reader::Waiting(digest) | Reader::Plain(digest) => digest.finish(),
            Reader::Gzip(decoder) => {
                // A client can leave before the end, and what arrived until then still counts.
                let _ = decoder.flush();
                decoder.get_mut().finish()
            }
        }
    }
}

pub(super) type Shared = Arc<Mutex<BodyCapture>>;

pub(super) fn finish(capture: &Shared) -> Captured {
    capture
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .finish()
}

type CompletionFn = Box<dyn FnOnce(Captured) + Send + Sync>;

/// Passes a body on unchanged and captures it on the way.
pub(super) struct TeeBody {
    inner: Incoming,
    capture: Shared,
    on_complete: Option<CompletionFn>,
}

impl TeeBody {
    pub(super) fn new(inner: Incoming, capture: Shared, on_complete: Option<CompletionFn>) -> Self {
        Self {
            inner,
            capture,
            on_complete,
        }
    }

    fn complete(&mut self) {
        if let Some(callback) = self.on_complete.take() {
            callback(finish(&self.capture));
        }
    }
}

impl Body for TeeBody {
    type Data = Bytes;
    type Error = hyper::Error;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Self::Data>, Self::Error>>> {
        let polled = Pin::new(&mut self.inner).poll_frame(cx);
        match &polled {
            Poll::Ready(Some(Ok(frame))) => {
                if let Some(data) = frame.data_ref() {
                    let mut capture = self.capture.lock().unwrap_or_else(PoisonError::into_inner);
                    capture.read(data);
                }
            }
            Poll::Ready(None | Some(Err(_))) => self.complete(),
            Poll::Pending => {}
        }
        polled
    }

    fn is_end_stream(&self) -> bool {
        self.inner.is_end_stream()
    }

    fn size_hint(&self) -> SizeHint {
        self.inner.size_hint()
    }
}

impl Drop for TeeBody {
    fn drop(&mut self) {
        self.complete();
    }
}
