//! Finds the JSON documents in a body as it streams: one, an array of them, or Server-Sent Events.

mod accounting;
mod json;
pub(crate) mod json_memory;
pub(crate) mod value_memory;

pub(crate) use accounting::{AccountingFields, accounting_body};
pub(crate) use json::Document;
use json::JsonScanner;
#[cfg(test)]
pub(crate) use json::map_heap_bytes;
use memchr::memchr;

const SSE_DATA_FIELD: &[u8] = b"data:";

#[derive(Debug)]
enum Framing {
    /// No content yet, and the headers did not say.
    Undetermined,
    Json,
    Sse(SseLine),
}

/// Position within the current Server-Sent Events line.
#[derive(Debug, Clone, Copy)]
enum SseLine {
    /// This many bytes of the line matched `data:` so far.
    Field(usize),
    Data,
    Ignored,
}

impl Default for SseLine {
    fn default() -> Self {
        Self::Field(0)
    }
}

#[derive(Debug)]
pub(crate) struct BodyScanner {
    framing: Framing,
    scanner: JsonScanner,
}

impl BodyScanner {
    pub(crate) fn new(content_type: &str) -> Self {
        let framing = if content_type.contains("text/event-stream") {
            Framing::Sse(SseLine::default())
        } else {
            Framing::Undetermined
        };
        Self {
            framing,
            scanner: JsonScanner::default(),
        }
    }

    #[cfg(test)]
    pub(crate) fn heap_bytes(&self) -> usize {
        self.scanner.heap_bytes()
    }

    pub(crate) const fn is_stream(&self) -> bool {
        matches!(self.framing, Framing::Sse(_))
    }

    /// Consume `bytes`, calling `emit` for each document they complete, with whether it is an event.
    pub(crate) fn feed(&mut self, bytes: &[u8], emit: &mut dyn FnMut(Document, bool)) {
        if matches!(self.framing, Framing::Undetermined)
            && let Some(first) = bytes.iter().find(|b| !b.is_ascii_whitespace())
        {
            self.framing = if matches!(first, b'{' | b'[') {
                Framing::Json
            } else {
                Framing::Sse(SseLine::default())
            };
        }
        match &mut self.framing {
            Framing::Undetermined => {}
            Framing::Json => self
                .scanner
                .feed(bytes, &mut |document| emit(document, false)),
            Framing::Sse(line) => read_sse(line, &mut self.scanner, bytes, &mut |document| {
                emit(document, true);
            }),
        }
    }

    /// Emit what an unfinished document had.
    pub(crate) fn finish(&mut self, emit: &mut dyn FnMut(Document, bool)) {
        let is_stream = self.is_stream();
        self.scanner
            .reset(&mut |document| emit(document, is_stream));
    }
}

fn read_sse(
    line: &mut SseLine,
    scanner: &mut JsonScanner,
    mut input: &[u8],
    emit: &mut dyn FnMut(Document),
) {
    while let Some((&byte, rest)) = input.split_first() {
        match *line {
            SseLine::Field(matched) if SSE_DATA_FIELD.get(matched) == Some(&byte) => {
                input = rest;
                *line = if matched + 1 == SSE_DATA_FIELD.len() {
                    SseLine::Data
                } else {
                    SseLine::Field(matched + 1)
                };
            }
            SseLine::Field(0) if byte == b'\r' => input = rest,
            SseLine::Field(0) if byte == b'\n' => {
                // A blank line ends the event.
                scanner.reset(emit);
                input = rest;
            }
            SseLine::Field(_) => *line = SseLine::Ignored,
            SseLine::Data | SseLine::Ignored => {
                let end = memchr(b'\n', input).map_or(input.len(), |at| at + 1);
                let (content, rest) = input.split_at_checked(end).unwrap_or((input, &[]));
                if matches!(*line, SseLine::Data) {
                    scanner.feed(content, emit);
                }
                if content.ends_with(b"\n") {
                    *line = SseLine::default();
                }
                input = rest;
            }
        }
    }
}
