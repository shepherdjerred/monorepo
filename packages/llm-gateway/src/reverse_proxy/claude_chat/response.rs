use crate::types::GatewayError;
use serde_json::{Map, Value, json};

/// Translate a whole Messages response into a chat completion.
pub(in crate::reverse_proxy) fn translate_response(
    mut message: Value,
    created: i64,
) -> Result<Value, GatewayError> {
    let unreadable = || GatewayError::Upstream("Claude sent an unreadable response".to_owned());
    let content = message.get_mut("content").map(Value::take);
    let Some(Value::Array(blocks)) = content else {
        return Err(unreadable());
    };
    let mut text = String::new();
    let mut calls = Vec::new();
    // A long answer is moved and not copied.
    for mut block in blocks {
        match block["type"].as_str() {
            Some("text") => match block.get_mut("text").map(Value::take) {
                Some(Value::String(first)) if text.is_empty() => text = first,
                Some(Value::String(next)) => text.push_str(&next),
                _ => return Err(unreadable()),
            },
            Some("tool_use") if is_callable(&block) && block["input"].is_object() => {
                calls.push(json!({
                    "id": block["id"],
                    "type": "function",
                    "function": {"name": block["name"], "arguments": block["input"].to_string()},
                }));
            }
            Some("tool_use") => return Err(unreadable()),
            // OpenAI's format has nowhere to put Claude's thinking.
            _ => {}
        }
    }
    let mut answer = Map::new();
    answer.insert("role".into(), json!("assistant"));
    answer.insert(
        "content".into(),
        if text.is_empty() && !calls.is_empty() {
            Value::Null
        } else {
            Value::String(text)
        },
    );
    answer.insert(
        "refusal".into(),
        message["stop_details"]["explanation"].clone(),
    );
    if !calls.is_empty() {
        answer.insert("tool_calls".into(), Value::Array(calls));
    }
    Ok(json!({
        "id": message["id"],
        "object": "chat.completion",
        "created": created,
        "model": message["model"],
        "choices": [{
            "index": 0,
            "message": answer,
            "logprobs": null,
            "finish_reason": finish_reason(message["stop_reason"].as_str()),
        }],
        "usage": usage(&message["usage"]),
    }))
}

/// A caller cannot answer a tool call without an id, or run one without a name.
pub(super) fn is_callable(tool_use: &Value) -> bool {
    tool_use["id"].is_string() && tool_use["name"].is_string()
}

/// OpenAI's closest reason. Anthropic publishes a mapping only for `schema_enforcement_failed`.
pub(super) fn finish_reason(stop_reason: Option<&str>) -> &'static str {
    match stop_reason {
        Some("end_turn" | "stop_sequence") => "stop",
        Some("tool_use") => "tool_calls",
        Some("refusal") => "content_filter",
        Some("max_tokens" | "model_context_window_exceeded" | "schema_enforcement_failed") => {
            "length"
        }
        other => {
            tracing::warn!(stop_reason = other, "unknown Claude stop reason");
            // Not `stop`: the answer may be incomplete.
            "length"
        }
    }
}

/// OpenAI counts cached tokens as part of the prompt; Anthropic counts them apart from it.
pub(super) fn usage(from: &Value) -> Value {
    let count = |value: &Value| value.as_u64().unwrap_or(0);
    let read = count(&from["cache_read_input_tokens"]);
    let written = count(&from["cache_creation_input_tokens"]);
    let prompt = count(&from["input_tokens"]) + read + written;
    let completion = count(&from["output_tokens"]);
    json!({
        "prompt_tokens": prompt,
        "completion_tokens": completion,
        "total_tokens": prompt + completion,
        "prompt_tokens_details": {"cached_tokens": read, "cache_write_tokens": written},
        "completion_tokens_details": {
            "reasoning_tokens": count(&from["output_tokens_details"]["thinking_tokens"]),
        },
    })
}

/// Translate an error. `body` may be anything, since a proxy in between can answer too.
pub(in crate::reverse_proxy) fn translate_error(body: &Value, status: u16) -> Value {
    error_body(
        &body["error"],
        &format!("Claude answered with status {status}"),
    )
}

pub(super) fn error_body(error: &Value, otherwise: &str) -> Value {
    json!({
        "error": {
            "message": error["message"].as_str().unwrap_or(otherwise),
            "type": error["type"].as_str().unwrap_or("api_error"),
            "param": null,
            "code": error["details"]["error_code"],
        }
    })
}
