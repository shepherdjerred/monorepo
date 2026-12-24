//! Keeps a body that would take far more memory than its text from being parsed in full.
//!
//! Its usage and model are still read, and the archive gets its text.

use super::{
    HttpExchange, ParsedExchange, WsDirection, WsExchange, WsFrame, is_sse_response,
    maybe_decompress_body,
};
use crate::body_scan::accounting_body;
use crate::body_scan::json_memory::{MAX_STRUCTURE_BYTES, structure_bytes, unparsed};
use std::borrow::Cow;
use std::collections::HashMap;

/// What reading an event takes besides its JSON.
const SSE_EVENT_BYTES: usize = 256;

pub(super) fn parse_http_bodies(
    exchange: &HttpExchange<'_>,
    parse: fn(&HttpExchange<'_>) -> ParsedExchange,
) -> ParsedExchange {
    let request = ReadableBody::http(exchange.request_headers, exchange.request_body);
    let response = ReadableBody::http(exchange.response_headers, exchange.response_body);
    let mut parsed = parse(&HttpExchange {
        request_body: &request.text,
        response_body: &response.text,
        ..exchange.clone()
    });
    if let Some(turn) = &mut parsed.turn {
        if let Some(body) = &request.unparsed {
            turn.request_body = unparsed(body);
        }
        if let Some(body) = &response.unparsed {
            turn.response_body = unparsed(body);
        }
    }
    parsed
}

pub(super) fn parse_ws_frames(
    exchange: &WsExchange<'_>,
    parse: fn(&WsExchange<'_>) -> ParsedExchange,
) -> ParsedExchange {
    let bodies: Vec<_> = exchange
        .frames
        .iter()
        .map(|frame| ReadableBody::json(Cow::Borrowed(frame.text.as_bytes())))
        .collect();
    let frames: Vec<_> = exchange
        .frames
        .iter()
        .zip(&bodies)
        .map(|(frame, body)| WsFrame {
            text: std::str::from_utf8(&body.text).unwrap_or_default(),
            ..frame.clone()
        })
        .collect();
    let mut parsed = parse(&WsExchange {
        frames: &frames,
        ..exchange.clone()
    });
    if let Some(turn) = &mut parsed.turn {
        for (frame, body) in exchange.frames.iter().zip(&bodies) {
            let archived = match frame.direction {
                WsDirection::ClientToServer => &mut turn.request_body,
                WsDirection::ServerToClient => &mut turn.response_body,
            };
            if let Some(body) = &body.unparsed {
                *archived = unparsed(body);
            }
        }
    }
    parsed
}

/// A body the parsers can build a tree from.
struct ReadableBody<'a> {
    text: Cow<'a, [u8]>,
    /// The whole body, if `text` has only the accounting fields because a tree would be too large.
    unparsed: Option<Cow<'a, [u8]>>,
}

impl<'a> ReadableBody<'a> {
    fn http(headers: &HashMap<String, String>, body: &'a [u8]) -> Self {
        let decoded = maybe_decompress_body(headers, body);
        if is_sse_response(headers, &decoded) {
            // Read line by line, so a quote left open in one event does not hide the next.
            let structure = decoded.split(|byte| *byte == b'\n').map(|line| {
                let is_event = line.starts_with(b"data:");
                structure_bytes(line) + if is_event { SSE_EVENT_BYTES } else { 0 }
            });
            Self::new(structure.sum(), "text/event-stream", decoded)
        } else {
            Self::json(decoded)
        }
    }

    fn json(body: Cow<'a, [u8]>) -> Self {
        Self::new(structure_bytes(&body), "application/json", body)
    }

    fn new(structure: usize, content_type: &str, body: Cow<'a, [u8]>) -> Self {
        if structure <= MAX_STRUCTURE_BYTES {
            return Self {
                text: body,
                unparsed: None,
            };
        }
        Self {
            text: Cow::Owned(accounting_body(content_type, &body)),
            unparsed: Some(body),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parsers::parse_http_exchange;
    use chrono::Utc;
    use serde_json::{Value, json};

    const USAGE: &str =
        r#""model":"claude-opus-4-6","usage":{"input_tokens":1000,"output_tokens":500}"#;

    fn bodies_and_tokens(request: &str, response: &str) -> Option<(Value, Value, u64, u64)> {
        let headers = HashMap::from([("content-type".to_owned(), "text/event-stream".to_owned())]);
        let turn = parse_http_exchange(&HttpExchange {
            host: "api.anthropic.com",
            method: "POST",
            path: "/v1/messages",
            status_code: 200,
            request_headers: &HashMap::new(),
            response_headers: &headers,
            request_body: request.as_bytes(),
            response_body: response.as_bytes(),
            caller_host: "host",
            started_at: Utc::now(),
            ended_at: Utc::now(),
        })
        .turn?;
        let usage = &turn.usage;
        let tokens = (usage.input_tokens, usage.output_tokens);
        assert_eq!(turn.model, "claude-opus-4-6");
        Some((turn.request_body, turn.response_body, tokens.0, tokens.1))
    }

    fn message_start() -> String {
        format!("data: {{\"type\":\"message_start\",\"message\":{{{USAGE}}}}}\n\n")
    }

    #[test]
    fn a_long_session_is_parsed_in_full() -> Result<(), &'static str> {
        // Shaped like a coding session, with less text for each call than real ones have.
        let call = json!([
            {"role": "assistant", "content": [
                {"type": "text", "text": "I will look."},
                {"type": "tool_use", "id": "toolu_1", "name": "Bash",
                 "input": {"command": "ls", "description": "x".repeat(200)}}
            ]},
            {"role": "user", "content": [
                {"type": "tool_result", "tool_use_id": "toolu_1", "is_error": false,
                 "content": [{"type": "text", "text": "y".repeat(4000)}]}
            ]}
        ]);
        let calls = 8 * 1024 * 1024 / (call.to_string().len() - 1);
        let messages: Vec<Value> = vec![call; calls]
            .into_iter()
            .flat_map(|call| call.as_array().cloned().unwrap_or_default())
            .collect();
        let session = json!({"model": "claude-opus-4-6", "messages": messages});
        let request = session.to_string();
        assert!(request.len() > 8_000_000);
        let (archived, ..) = bodies_and_tokens(&request, &message_start()).ok_or("no turn")?;
        assert!(archived == session);
        Ok(())
    }

    #[test]
    fn a_body_of_many_small_values_keeps_its_usage_and_text() -> Result<(), &'static str> {
        let dense = r#"{"":0},"#.repeat(100_000);
        let request = format!(r#"{{"model":"claude-opus-4-6","messages":[{dense}{{}}]}}"#);
        // The first event leaves a quote open, which must not hide the others.
        let events = format!("data: \"\n\ndata: [{dense}0]\n\n{}", message_start());
        let (archived_request, archived_response, input, output) =
            bodies_and_tokens(&request, &events).ok_or("no turn")?;
        assert!(archived_request["text"] == request);
        assert!(archived_response["text"] == events);
        assert_eq!((input, output), (1000, 500));
        Ok(())
    }
}
