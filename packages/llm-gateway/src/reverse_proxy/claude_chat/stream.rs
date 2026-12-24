use super::response::{error_body, finish_reason, usage};
use memchr::memchr;
use serde_json::{Map, Value, json};

/// A line longer than this is not an event the API sends.
const MAX_LINE_BYTES: usize = 32 * 1024 * 1024;

/// Turns a Messages event stream into chat completion chunks as it arrives.
pub(in crate::reverse_proxy) struct ChunkTranslator {
    include_usage: bool,
    created: i64,
    line: Vec<u8>,
    id: Value,
    model: Value,
    usage: Map<String, Value>,
    stop_reason: Option<String>,
    /// How many tool calls have started. OpenAI numbers them apart from other content.
    tool_calls: usize,
    /// The open tool call has sent no arguments yet.
    awaiting_arguments: bool,
    finished: bool,
}

impl ChunkTranslator {
    pub(in crate::reverse_proxy) fn new(include_usage: bool, created: i64) -> Self {
        Self {
            include_usage,
            created,
            line: Vec::new(),
            id: Value::Null,
            model: Value::Null,
            usage: Map::new(),
            stop_reason: None,
            tool_calls: 0,
            awaiting_arguments: false,
            finished: false,
        }
    }

    /// Take the next bytes of the event stream and return the chunks they complete.
    pub(in crate::reverse_proxy) fn push(&mut self, mut bytes: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        while let Some(end) = memchr(b'\n', bytes) {
            let (head, rest) = bytes.split_at(end);
            self.line.extend_from_slice(head);
            bytes = rest.get(1..).unwrap_or_default();
            let line = std::mem::take(&mut self.line);
            // Every event names itself in its data, so the `event:` lines add nothing.
            if let Some(data) = line.strip_prefix(b"data:")
                && let Ok(event) = serde_json::from_slice::<Value>(data)
            {
                self.event(&event, &mut out);
            }
        }
        if self.line.len() + bytes.len() <= MAX_LINE_BYTES {
            self.line.extend_from_slice(bytes);
        }
        out
    }

    fn event(&mut self, event: &Value, out: &mut Vec<u8>) {
        if self.finished {
            return;
        }
        match event["type"].as_str() {
            Some("message_start") => {
                let message = &event["message"];
                self.id = message["id"].clone();
                self.model = message["model"].clone();
                self.update_usage(&message["usage"]);
                self.delta(json!({"role": "assistant", "content": ""}), out);
            }
            Some("content_block_start") => self.block_start(&event["content_block"], out),
            Some("content_block_delta") => self.block_delta(&event["delta"], out),
            Some("content_block_stop") if self.awaiting_arguments => {
                self.awaiting_arguments = false;
                self.arguments("{}", out);
            }
            Some("message_delta") => {
                self.update_usage(&event["usage"]);
                if let Some(reason) = event["delta"]["stop_reason"].as_str() {
                    self.stop_reason = Some(reason.to_owned());
                }
                if let Some(refusal) = event["delta"]["stop_details"]["explanation"].as_str() {
                    self.delta(json!({"refusal": refusal}), out);
                }
            }
            Some("message_stop") => self.finish(out),
            Some("error") => {
                // Ending without `[DONE]` marks the answer as incomplete.
                self.finished = true;
                write_data(&error_body(&event["error"], "Claude's stream failed"), out);
            }
            _ => {}
        }
    }

    fn block_start(&mut self, block: &Value, out: &mut Vec<u8>) {
        match block["type"].as_str() {
            Some("tool_use") => {
                let index = self.tool_calls;
                self.tool_calls += 1;
                self.awaiting_arguments = true;
                self.delta(
                    json!({"tool_calls": [{
                        "index": index,
                        "id": block["id"],
                        "type": "function",
                        "function": {"name": block["name"], "arguments": ""},
                    }]}),
                    out,
                );
            }
            Some("text") => self.text(&block["text"], out),
            _ => {}
        }
    }

    fn block_delta(&mut self, delta: &Value, out: &mut Vec<u8>) {
        match delta["type"].as_str() {
            Some("text_delta") => self.text(&delta["text"], out),
            Some("input_json_delta") => {
                let part = delta["partial_json"].as_str().unwrap_or_default();
                if !part.is_empty() {
                    self.awaiting_arguments = false;
                    self.arguments(part, out);
                }
            }
            _ => {}
        }
    }

    fn text(&self, text: &Value, out: &mut Vec<u8>) {
        if text.as_str().is_some_and(|text| !text.is_empty()) {
            self.delta(json!({"content": text}), out);
        }
    }

    fn arguments(&self, part: &str, out: &mut Vec<u8>) {
        let index = self.tool_calls.saturating_sub(1);
        self.delta(
            json!({"tool_calls": [{"index": index, "function": {"arguments": part}}]}),
            out,
        );
    }

    /// Counts are running totals, so a later one replaces an earlier one.
    fn update_usage(&mut self, usage: &Value) {
        let counts = usage.as_object().into_iter().flatten();
        for (name, count) in counts.filter(|(_, count)| !count.is_null()) {
            self.usage.insert(name.clone(), count.clone());
        }
    }

    fn finish(&mut self, out: &mut Vec<u8>) {
        self.finished = true;
        let reason = finish_reason(self.stop_reason.as_deref());
        self.chunk(
            json!([{"index": 0, "delta": {}, "logprobs": null, "finish_reason": reason}]),
            Value::Null,
            out,
        );
        if self.include_usage {
            let usage = usage(&Value::Object(self.usage.clone()));
            self.chunk(json!([]), usage, out);
        }
        out.extend_from_slice(b"data: [DONE]\n\n");
    }

    fn delta(&self, delta: Value, out: &mut Vec<u8>) {
        self.chunk(
            json!([{"index": 0, "delta": delta, "logprobs": null, "finish_reason": null}]),
            Value::Null,
            out,
        );
    }

    fn chunk(&self, choices: Value, usage: Value, out: &mut Vec<u8>) {
        let mut chunk = json!({
            "id": self.id,
            "object": "chat.completion.chunk",
            "created": self.created,
            "model": self.model,
            "choices": choices,
        });
        if self.include_usage {
            chunk["usage"] = usage;
        }
        write_data(&chunk, out);
    }
}

fn write_data(value: &Value, out: &mut Vec<u8>) {
    out.extend_from_slice(b"data: ");
    out.extend_from_slice(value.to_string().as_bytes());
    out.extend_from_slice(b"\n\n");
}
