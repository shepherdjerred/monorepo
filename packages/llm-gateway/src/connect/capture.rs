//! Copies intercepted bodies for the provider parsers while they stream past.

use crate::body_scan::{BodyScanner, Document};
use bytes::Bytes;
use flate2::write::GzDecoder;
use hyper::body::{Body, Frame, Incoming, SizeHint};
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::io::{self, Write};
use std::pin::Pin;
use std::sync::{Arc, Mutex, PoisonError};
use std::task::{Context, Poll};

const GZIP_MAGIC: u8 = 0x1f;
/// Kinds of event kept from beyond the limit. Providers use fewer than five that carry usage.
const MAX_LATER_EVENTS: usize = 8;

/// The start of a decoded body, and the accounting fields of whatever follows it.
///
/// Usage usually comes last, so it would be lost if a long body were only cut off.
struct Digest {
    start: Vec<u8>,
    max_bytes: usize,
    truncated: bool,
    /// `None` for a compression this gateway cannot read.
    scanner: Option<BodyScanner>,
    later: Vec<Map<String, Value>>,
}

impl Digest {
    fn read(&mut self, bytes: &[u8]) {
        let room = self.max_bytes.saturating_sub(self.start.len());
        let (kept, rest) = bytes.split_at(room.min(bytes.len()));
        self.start.extend_from_slice(kept);
        self.scan(kept);
        if !rest.is_empty() {
            self.truncated = true;
            self.scan(rest);
        }
    }

    fn scan(&mut self, bytes: &[u8]) {
        let (truncated, later) = (self.truncated, &mut self.later);
        if let Some(scanner) = &mut self.scanner {
            scanner.feed(bytes, &mut |document, _| {
                if truncated {
                    keep(later, document);
                }
            });
        }
    }

    /// The whole body, or its start followed by the accounting fields of the rest.
    fn finish(&mut self) -> Vec<u8> {
        let mut body = std::mem::take(&mut self.start);
        let Some(scanner) = self.scanner.as_mut().filter(|_| self.truncated) else {
            return body;
        };
        let later = &mut self.later;
        scanner.finish(&mut |document, _| keep(later, document));
        if later.is_empty() {
            return body;
        }
        if !scanner.is_stream() {
            // Half a JSON document cannot be read, so its fields replace it.
            body.clear();
            let fields = later.drain(..).flatten().collect();
            body.extend_from_slice(Value::Object(fields).to_string().as_bytes());
            return body;
        }
        for event in later.drain(..) {
            // The blank line also ends the event that the limit cut in two.
            body.extend_from_slice(b"\n\ndata: ");
            body.extend_from_slice(Value::Object(event).to_string().as_bytes());
        }
        body.extend_from_slice(b"\n\n");
        body
    }
}

/// Keep the latest fields of each kind of event, marked as an extract.
fn keep(later: &mut Vec<Map<String, Value>>, document: Document) {
    let Value::Object(mut fields) = document.into_value() else {
        return;
    };
    if fields.keys().all(|key| key == "type") {
        return;
    }
    fields.insert("truncated".to_owned(), Value::Bool(true));
    let kind = fields.get("type");
    if let Some(known) = later.iter_mut().find(|event| event.get("type") == kind) {
        known.extend(fields);
    } else if later.len() < MAX_LATER_EVENTS {
        later.push(fields);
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

    pub(super) fn new(headers: &HashMap<String, String>, max_bytes: usize) -> Shared {
        let content_type = headers.get("content-type").map(|v| v.to_ascii_lowercase());
        let encoding = headers
            .get("content-encoding")
            .map(|v| v.to_ascii_lowercase());
        let encoding = encoding.as_deref().unwrap_or_default();
        let readable = matches!(encoding, "" | "identity") || encoding.contains("gzip");
        let digest = Digest {
            start: Vec::new(),
            max_bytes,
            truncated: false,
            scanner: readable
                .then(|| BodyScanner::new(content_type.as_deref().unwrap_or_default())),
            later: Vec::new(),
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
                // After invalid data the decoder refuses more, and keeps what it had.
                if let Err(err) = decoder.write_all(bytes) {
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
        digest.start.capacity()
            + digest.scanner.as_ref().map_or(0, BodyScanner::heap_bytes)
            + digest
                .later
                .iter()
                .map(crate::body_scan::map_heap_bytes)
                .sum::<usize>()
    }

    pub(super) fn finish(&mut self) -> Vec<u8> {
        match &mut self.0 {
            Reader::Off => Vec::new(),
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

pub(super) fn finish(capture: &Shared) -> Vec<u8> {
    capture
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .finish()
}

type CompletionFn = Box<dyn FnOnce(Vec<u8>) + Send + Sync>;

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
