//! Incremental reader of the few JSON fields that accounting needs.
//!
//! Bodies can be far larger than anything worth buffering, and the usage object usually comes
//! last. The scanner walks JSON as bytes arrive, keeps only the allowlisted fields, and skips
//! everything else, so its memory does not depend on the size of the body. It does not
//! validate: malformed input yields missing fields, never an error.

use memchr::memchr2;
use serde_json::{Map, Value};

/// Largest single field kept. Usage objects are well under 1 KiB. Parsed JSON can take over 30
/// times the memory of its text, so this also decides how much a hostile body can hold.
pub(crate) const MAX_FIELD_BYTES: usize = 8 * 1024;
const MAX_KEY_BYTES: usize = 32;
const MAX_DEPTH: usize = 128;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Role {
    /// The array of response chunks Gemini streams without `alt=sse`.
    ChunkArray,
    Document,
    /// The `response` object of an OpenAI Responses event.
    Response,
    /// The `message` object of an Anthropic event.
    Message,
    /// The `request` object of an Antigravity request.
    Request,
    Other,
}

#[derive(Debug, Clone, Copy)]
struct Container {
    role: Role,
    is_object: bool,
    expects_key: bool,
    key: Option<&'static str>,
}

#[derive(Debug)]
struct Capture {
    role: Role,
    key: &'static str,
    depth: usize,
    is_scalar: bool,
    bytes: Vec<u8>,
    overflowed: bool,
}

/// The kept fields of one JSON document.
#[derive(Debug, Default)]
pub(crate) struct Document {
    root: Map<String, Value>,
    response: Map<String, Value>,
    message: Map<String, Value>,
    request: Map<String, Value>,
    generated_content: bool,
    images: u64,
    image_urls: u64,
    pub(crate) in_chunk_array: bool,
}

impl Document {
    fn kind(&self) -> Option<&str> {
        self.root.get("type").and_then(Value::as_str)
    }

    /// Whether this event carries generated output rather than stream bookkeeping.
    pub(crate) fn has_output(&self) -> bool {
        self.kind().map_or(self.generated_content, |kind| {
            kind.ends_with(".delta") || kind == "content_block_delta"
        })
    }

    /// Finished images, by inline data or, for the images API, by link.
    pub(crate) fn image_count(&self, count_urls: bool) -> u64 {
        if self.kind().is_some_and(|kind| kind.contains("partial")) {
            return 0;
        }
        // An image is given one way or the other, so a response with both describes each twice.
        self.images
            .max(if count_urls { self.image_urls } else { 0 })
    }

    /// The kept fields in the shape of the original document.
    pub(crate) fn into_value(self) -> Value {
        let mut root = self.root;
        let objects = [
            ("response", self.response),
            ("message", self.message),
            ("request", self.request),
        ];
        for (key, fields) in objects {
            if !fields.is_empty() {
                root.insert(key.to_owned(), Value::Object(fields));
            }
        }
        Value::Object(root)
    }

    fn insert(&mut self, role: Role, key: &str, value: Value) {
        let fields = match role {
            Role::Document => &mut self.root,
            Role::Response => &mut self.response,
            Role::Message => &mut self.message,
            Role::Request => &mut self.request,
            Role::ChunkArray | Role::Other => return,
        };
        fields.insert(key.to_owned(), value);
    }
}

#[derive(Debug, Default)]
pub(crate) struct JsonScanner {
    stack: Vec<Container>,
    document: Document,
    in_string: bool,
    escaped: bool,
    /// The current string is an object key, collected in `key`.
    reading_key: bool,
    key: Vec<u8>,
    in_scalar: bool,
    /// The current string is generated content if it turns out not to be empty.
    awaiting_content: bool,
    capture: Option<Capture>,
    /// Nesting passed `MAX_DEPTH`; ignore input until the next reset.
    abandoned: bool,
}

impl JsonScanner {
    /// Heap in use between two calls, including unused capacity.
    #[cfg(test)]
    pub(crate) fn heap_bytes(&self) -> usize {
        let document = &self.document;
        self.stack.capacity() * size_of::<Container>()
            + self.key.capacity()
            + self.capture.as_ref().map_or(0, |c| c.bytes.capacity())
            + [
                &document.root,
                &document.response,
                &document.message,
                &document.request,
            ]
            .into_iter()
            .map(map_heap_bytes)
            .sum::<usize>()
    }

    /// Consume `input`, calling `emit` for each document it completes.
    pub(crate) fn feed(&mut self, mut input: &[u8], emit: &mut dyn FnMut(Document)) {
        while !self.abandoned
            && let Some((&byte, rest)) = input.split_first()
        {
            if self.in_string {
                input = self.feed_string(input);
            } else {
                self.feed_token(byte, emit);
                input = rest;
            }
        }
    }

    /// Emit what an unfinished document had and start afresh.
    pub(crate) fn reset(&mut self, emit: &mut dyn FnMut(Document)) {
        if !self.stack.is_empty() {
            emit(std::mem::take(&mut self.document));
        }
        *self = Self::default();
    }

    /// Consume string bytes up to the next quote or backslash, returning the rest.
    fn feed_string<'a>(&mut self, input: &'a [u8]) -> &'a [u8] {
        let length = if self.escaped {
            1
        } else {
            memchr2(b'"', b'\\', input).map_or(input.len(), |at| at + 1)
        };
        let (segment, rest) = input.split_at_checked(length).unwrap_or((input, &[]));
        if self.awaiting_content {
            self.awaiting_content = false;
            self.document.generated_content |= segment != b"\"";
        }
        self.keep(segment);
        if self.escaped {
            self.escaped = false;
            return rest;
        }
        match segment.last() {
            Some(b'"') => self.end_string(),
            Some(b'\\') => self.escaped = true,
            _ => {}
        }
        rest
    }

    fn end_string(&mut self) {
        self.in_string = false;
        if self.reading_key {
            self.reading_key = false;
            let key = known_key(self.key.strip_suffix(b"\"").unwrap_or(&self.key));
            self.key.clear();
            if let Some(object) = self.stack.last_mut() {
                object.key = key;
            }
        } else {
            self.end_value();
        }
    }

    fn feed_token(&mut self, byte: u8, emit: &mut dyn FnMut(Document)) {
        let ends_scalar = matches!(byte, b',' | b'}' | b']') || byte.is_ascii_whitespace();
        if self.in_scalar && ends_scalar {
            self.in_scalar = false;
            if self.capture.as_ref().is_some_and(|c| c.is_scalar) {
                self.end_value();
            }
        }
        match byte {
            b'"' => {
                self.in_string = true;
                match self.stack.last_mut() {
                    Some(object) if object.is_object && object.expects_key => {
                        object.expects_key = false;
                        self.reading_key = true;
                    }
                    _ => self.begin_value(byte),
                }
                self.keep_captured(&[byte]);
            }
            b'{' | b'[' => {
                let role = self.child_role(byte);
                self.begin_value(byte);
                self.keep_captured(&[byte]);
                self.push(role, byte == b'{');
            }
            b'}' | b']' => {
                self.keep_captured(&[byte]);
                let closed = self.stack.pop();
                self.end_value();
                if closed.is_some_and(|c| c.role == Role::Document) {
                    let mut document = std::mem::take(&mut self.document);
                    document.in_chunk_array = !self.stack.is_empty();
                    emit(document);
                }
            }
            b',' => {
                self.keep_captured(&[byte]);
                if let Some(object) = self.stack.last_mut() {
                    object.expects_key = object.is_object;
                    object.key = None;
                }
            }
            b':' => self.keep_captured(&[byte]),
            _ if byte.is_ascii_whitespace() => {}
            _ => {
                if !self.in_scalar {
                    self.in_scalar = true;
                    self.begin_value(byte);
                }
                self.keep_captured(&[byte]);
            }
        }
    }

    fn push(&mut self, role: Role, is_object: bool) {
        if self.stack.len() >= MAX_DEPTH {
            self.abandoned = true;
            return;
        }
        self.stack.push(Container {
            role,
            is_object,
            expects_key: is_object,
            key: None,
        });
    }

    fn child_role(&self, opening: u8) -> Role {
        let is_object = opening == b'{';
        match self.stack.last() {
            None if is_object => Role::Document,
            None => Role::ChunkArray,
            Some(parent) => match (parent.role, parent.key) {
                (Role::ChunkArray, _) if is_object => Role::Document,
                (Role::Document, Some("response")) if is_object => Role::Response,
                (Role::Document, Some("message")) if is_object => Role::Message,
                (Role::Document, Some("request")) if is_object => Role::Request,
                _ => Role::Other,
            },
        }
    }

    /// Note a value that starts with `first`, under the current key.
    fn begin_value(&mut self, first: u8) {
        let Some(&Container {
            role,
            key: Some(key),
            is_object: true,
            ..
        }) = self.stack.last()
        else {
            return;
        };
        match key {
            "b64_json" | "inlineData" | "inline_data" if first != b'n' => {
                self.document.images = self.document.images.saturating_add(1);
                self.document.generated_content = true;
            }
            "url" if first == b'"' => {
                self.document.image_urls = self.document.image_urls.saturating_add(1);
            }
            "content" | "text" | "reasoning" | "reasoning_content" | "arguments" | "refusal" => {
                self.awaiting_content = first == b'"';
            }
            _ => {}
        }
        if self.capture.is_none() && is_kept(role, key) {
            self.capture = Some(Capture {
                role,
                key,
                depth: self.stack.len(),
                is_scalar: !matches!(first, b'"' | b'{' | b'['),
                bytes: Vec::new(),
                overflowed: false,
            });
        }
    }

    /// Finish the captured field if the value that just ended is that field.
    fn end_value(&mut self) {
        let depth = self.stack.len();
        let Some(capture) = self.capture.take_if(|c| c.depth >= depth) else {
            return;
        };
        if !capture.overflowed
            && let Ok(value) = serde_json::from_slice(&capture.bytes)
        {
            self.document.insert(capture.role, capture.key, value);
        }
    }

    fn keep(&mut self, segment: &[u8]) {
        if self.reading_key && self.key.len() <= MAX_KEY_BYTES {
            let room = MAX_KEY_BYTES + 1 - self.key.len();
            self.key.extend(segment.iter().take(room));
        }
        self.keep_captured(segment);
    }

    fn keep_captured(&mut self, segment: &[u8]) {
        let Some(capture) = &mut self.capture else {
            return;
        };
        if capture.bytes.len() + segment.len() > MAX_FIELD_BYTES {
            capture.overflowed = true;
            capture.bytes = Vec::new();
        }
        if !capture.overflowed {
            capture.bytes.extend_from_slice(segment);
        }
    }
}

fn is_kept(role: Role, key: &str) -> bool {
    match role {
        Role::Document => matches!(
            key,
            "usage"
                | "usageMetadata"
                | "x_groq"
                | "model"
                | "modelVersion"
                | "service_tier"
                | "duration"
                | "type"
                | "rate_limits"
                | "subscription_usage"
                | "user_prompt_id"
        ),
        Role::Response => matches!(
            key,
            "usage"
                | "usageMetadata"
                | "model"
                | "modelVersion"
                | "service_tier"
                | "cost_in_usd_ticks"
        ),
        Role::Message => matches!(key, "usage" | "model" | "service_tier"),
        Role::Request => key == "sessionId",
        Role::ChunkArray | Role::Other => false,
    }
}

fn known_key(raw: &[u8]) -> Option<&'static str> {
    [
        "usage",
        "usageMetadata",
        "x_groq",
        "model",
        "modelVersion",
        "service_tier",
        "duration",
        "type",
        "rate_limits",
        "subscription_usage",
        "user_prompt_id",
        "cost_in_usd_ticks",
        "sessionId",
        "response",
        "message",
        "request",
        "b64_json",
        "inlineData",
        "inline_data",
        "url",
        "content",
        "text",
        "reasoning",
        "reasoning_content",
        "arguments",
        "refusal",
    ]
    .into_iter()
    .find(|known| known.as_bytes() == raw)
}

/// An estimate: map entries are counted without the map's own overhead.
#[cfg(test)]
pub(crate) fn map_heap_bytes(map: &Map<String, Value>) -> usize {
    fn value_heap_bytes(value: &Value) -> usize {
        match value {
            Value::String(text) => text.capacity(),
            Value::Array(items) => {
                items.capacity() * size_of::<Value>()
                    + items.iter().map(value_heap_bytes).sum::<usize>()
            }
            Value::Object(fields) => map_heap_bytes(fields),
            Value::Null | Value::Bool(_) | Value::Number(_) => 0,
        }
    }
    map.iter()
        .map(|(key, value)| size_of::<(String, Value)>() + key.capacity() + value_heap_bytes(value))
        .sum()
}

#[cfg(test)]
mod tests;
