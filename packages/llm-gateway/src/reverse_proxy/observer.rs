//! What a proxied response reported, read from its bytes as they pass through.

use super::json_scan::{Document, JsonScanner};
use super::operation::Operation;
use crate::types::NormalizedUsage;
use crate::usage::{extract_usage_from_value, finalize_total_tokens};
use flate2::write::GzDecoder;
use memchr::memchr;
use serde_json::Value;
use std::io::{self, Write};
use std::time::Instant;

const SSE_DATA_FIELD: &[u8] = b"data:";

/// Usage, model and timing taken from a whole response, however much of its body was archived.
#[derive(Debug, Default)]
pub(super) struct ResponseFacts {
    pub(super) usage: NormalizedUsage,
    pub(super) model: Option<String>,
    pub(super) ttft_ms: Option<u64>,
}

/// Watches a response body without buffering or altering it. Bytes it cannot understand cost only
/// the facts they held.
pub(super) enum ResponseObserver {
    Identity(Box<FactReader>),
    Gzip(Box<GzDecoder<FactReader>>),
    /// The body is not text this gateway can read, or its compression proved invalid.
    Closed(Box<ResponseFacts>),
}

impl ResponseObserver {
    pub(super) fn new(
        content_type: Option<&str>,
        content_encoding: Option<&str>,
        operation: Operation,
        started: Instant,
    ) -> Self {
        let content_type = content_type.unwrap_or_default().to_ascii_lowercase();
        let is_media = ["audio/", "image/", "video/", "application/octet-stream"]
            .iter()
            .any(|media| content_type.starts_with(media));
        if is_media {
            return Self::Closed(Box::default());
        }
        let reader = FactReader {
            framing: if content_type.contains("text/event-stream") {
                Framing::Sse(SseLine::default())
            } else {
                Framing::Undetermined
            },
            scanner: JsonScanner::default(),
            facts: ResponseFacts::default(),
            operation,
            started,
        };
        match content_encoding.map(str::to_ascii_lowercase).as_deref() {
            None | Some("" | "identity") => Self::Identity(Box::new(reader)),
            Some(encoding) if encoding.contains("gzip") => {
                Self::Gzip(Box::new(GzDecoder::new(reader)))
            }
            Some(_) => Self::Closed(Box::default()),
        }
    }

    pub(super) fn observe(&mut self, chunk: &[u8]) {
        match self {
            Self::Identity(reader) => reader.read(chunk),
            Self::Gzip(decoder) => {
                // Flushing each chunk makes its events visible now, which TTFT depends on.
                if decoder
                    .write_all(chunk)
                    .and_then(|()| decoder.flush())
                    .is_err()
                {
                    let facts = decoder.get_mut().finish();
                    *self = Self::Closed(Box::new(facts));
                }
            }
            Self::Closed(_) => {}
        }
    }

    pub(super) fn finish(&mut self) -> ResponseFacts {
        match self {
            Self::Identity(reader) => reader.finish(),
            Self::Gzip(decoder) => decoder.get_mut().finish(),
            Self::Closed(facts) => std::mem::take(&mut **facts),
        }
    }
}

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

pub(super) struct FactReader {
    framing: Framing,
    scanner: JsonScanner,
    facts: ResponseFacts,
    operation: Operation,
    started: Instant,
}

impl Write for FactReader {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.read(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl FactReader {
    fn read(&mut self, bytes: &[u8]) {
        if matches!(self.framing, Framing::Undetermined)
            && let Some(first) = bytes.iter().find(|b| !b.is_ascii_whitespace())
        {
            self.framing = if matches!(first, b'{' | b'[') {
                Framing::Json
            } else {
                Framing::Sse(SseLine::default())
            };
        }
        let mut context = Context {
            facts: &mut self.facts,
            operation: self.operation,
            started: self.started,
            is_stream: matches!(self.framing, Framing::Sse(_)),
        };
        let mut emit = |document| context.record(document);
        match &mut self.framing {
            Framing::Undetermined => {}
            Framing::Json => self.scanner.feed(bytes, &mut emit),
            Framing::Sse(line) => read_sse(line, &mut self.scanner, bytes, &mut emit),
        }
    }

    fn finish(&mut self) -> ResponseFacts {
        let mut context = Context {
            facts: &mut self.facts,
            operation: self.operation,
            started: self.started,
            is_stream: false,
        };
        self.scanner.reset(&mut |document| context.record(document));
        finalize_total_tokens(&mut self.facts.usage);
        std::mem::take(&mut self.facts)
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

struct Context<'a> {
    facts: &'a mut ResponseFacts,
    operation: Operation,
    started: Instant,
    is_stream: bool,
}

impl Context<'_> {
    fn record(&mut self, document: Document) {
        let facts = &mut *self.facts;
        if facts.ttft_ms.is_none()
            && (self.is_stream || document.in_chunk_array)
            && document.has_output()
        {
            facts.ttft_ms = u64::try_from(self.started.elapsed().as_millis()).ok();
        }
        let images = document.image_count(self.operation == Operation::Images);
        facts.usage.image_count = facts.usage.image_count.saturating_add(images);

        let value = document.into_value();
        if facts.model.is_none() {
            facts.model = model_name(&value).map(str::to_owned);
        }
        extract_usage_from_value(&mut facts.usage, &value);
        if self.operation.is_transcription()
            && let Some(seconds) = value.get("duration").and_then(seconds)
        {
            facts.usage.audio_duration_seconds = Some(seconds);
        }
    }
}

fn model_name(value: &Value) -> Option<&str> {
    [
        "/model",
        "/modelVersion",
        "/response/model",
        "/message/model",
    ]
    .into_iter()
    .find_map(|path| value.pointer(path).and_then(Value::as_str))
}

/// Whisper has reported `duration` both as a number and as a string.
fn seconds(value: &Value) -> Option<f64> {
    value
        .as_f64()
        .or_else(|| value.as_str()?.parse().ok())
        .filter(|seconds| seconds.is_finite() && *seconds >= 0.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::Compression;
    use flate2::write::GzEncoder;

    const STREAM: &str = "event: response.created\r\ndata: {\"type\":\"response.created\",\"response\":{\"model\":\"m-1\",\"service_tier\":\"auto\"}}\r\n\r\n: ping\r\n\r\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"hi\"}\r\n\r\ndata: {\"type\":\"response.completed\",\"response\":{\"model\":\"m-1\",\"service_tier\":\"flex\",\"usage\":{\"input_tokens\":7,\"output_tokens\":5}}}\r\n\r\ndata: [DONE]\r\n\r\n";

    fn observe(
        content_type: Option<&str>,
        encoding: Option<&str>,
        operation: Operation,
        chunks: &[&[u8]],
    ) -> ResponseFacts {
        let mut observer = ResponseObserver::new(content_type, encoding, operation, Instant::now());
        for chunk in chunks {
            observer.observe(chunk);
        }
        observer.finish()
    }

    fn assert_stream_facts(facts: &ResponseFacts) {
        assert_eq!(facts.model.as_deref(), Some("m-1"));
        assert_eq!(facts.usage.service_tier.as_deref(), Some("flex"));
        assert_eq!(facts.usage.input_tokens, 7);
        assert_eq!(facts.usage.output_tokens, 5);
        assert_eq!(facts.usage.total_tokens, 12);
        assert!(facts.ttft_ms.is_some());
    }

    #[test]
    fn reads_a_stream_split_at_any_byte() {
        for split in 0..=STREAM.len() {
            let (head, tail) = STREAM.as_bytes().split_at(split);
            for content_type in [Some("text/event-stream"), None] {
                assert_stream_facts(&observe(
                    content_type,
                    None,
                    Operation::Responses,
                    &[head, tail],
                ));
            }
        }
    }

    #[test]
    fn reads_gzip_as_it_arrives_and_keeps_facts_when_it_breaks() -> io::Result<()> {
        let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(STREAM.as_bytes())?;
        encoder.flush()?;
        let flushed = encoder.get_ref().len();
        let compressed = encoder.finish()?;
        let bytes: Vec<&[u8]> = compressed.chunks(1).collect();
        let facts = observe(None, Some("gzip"), Operation::Responses, &bytes);
        assert_stream_facts(&facts);

        let (body, _) = compressed.split_at(flushed);
        let facts = observe(
            None,
            Some("gzip"),
            Operation::Responses,
            &[body, &[0xff; 64], body],
        );
        assert_stream_facts(&facts);
        let facts = observe(
            None,
            Some("gzip"),
            Operation::Responses,
            &[STREAM.as_bytes()],
        );
        assert_eq!(facts.usage, NormalizedUsage::default());
        Ok(())
    }

    #[test]
    fn whole_responses_have_no_ttft_and_chunk_arrays_do() {
        let body =
            br#"{"model":"m","choices":[{"message":{"content":"a"}}],"usage":{"prompt_tokens":1}}"#;
        let facts = observe(
            Some("application/json"),
            None,
            Operation::ChatCompletions,
            &[body],
        );
        assert_eq!((facts.usage.input_tokens, facts.ttft_ms), (1, None));
        let body = br#"[{"candidates":[{"content":{"parts":[{"text":"a"}]}}]},
            {"modelVersion":"g","usageMetadata":{"promptTokenCount":2,"candidatesTokenCount":3,"thoughtsTokenCount":4}}]"#;
        let facts = observe(
            Some("application/json"),
            None,
            Operation::GenerateContent,
            &[body],
        );
        assert_eq!(facts.model.as_deref(), Some("g"));
        assert_eq!(facts.usage.output_tokens, 7);
        assert!(facts.ttft_ms.is_some());
    }

    #[test]
    fn transcription_duration_comes_from_the_response() {
        let duration = |body: &str, operation| {
            observe(None, None, operation, &[body.as_bytes()])
                .usage
                .audio_duration_seconds
        };
        let transcription = Operation::Transcriptions;
        assert_eq!(duration(r#"{"duration":"8.5"}"#, transcription), Some(8.5));
        assert_eq!(duration(r#"{"duration":-1}"#, transcription), None);
        assert_eq!(duration(r#"{"duration":8.5}"#, Operation::Responses), None);
        let usage = r#"{"usage":{"type":"duration","seconds":9}}"#;
        assert_eq!(duration(usage, transcription), Some(9.0));
    }

    #[test]
    fn media_is_not_read() {
        let facts = observe(
            Some("audio/mpeg"),
            None,
            Operation::Speech,
            &[STREAM.as_bytes()],
        );
        assert_eq!(facts.model, None);
    }
}
