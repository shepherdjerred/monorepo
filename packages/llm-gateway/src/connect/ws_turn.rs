//! Bounded capture of the WebSocket frames that describe one Codex turn.
//!
//! A turn streams thousands of delta frames. Only the client's request and the frame that ends the
//! turn (or reports rate limits) carry anything recorded, so only those are kept.

use crate::body_scan::BodyScanner;
use crate::parsers::{WsDirection, WsFrame};
use chrono::{DateTime, Utc};
use serde_json::{Value, json};

/// Largest client request frame kept for the archive; a longer one keeps only its type and model.
const MAX_REQUEST_FRAME_BYTES: usize = 4 * 1024 * 1024;

/// A server frame that has something to record.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum ServerSignal {
    RateLimits,
    Completed,
}

/// The accounting fields of a frame, which has to be a whole JSON object.
fn probe(text: &str) -> Option<Value> {
    let mut found = None;
    BodyScanner::new("application/json").feed(text.as_bytes(), &mut |document, _| {
        found.get_or_insert_with(|| document.into_value());
    });
    found
}

struct RequestFrame {
    text: String,
    at: DateTime<Utc>,
}

/// The frames of the turn in progress.
pub(super) struct WsTurn {
    started_at: Option<DateTime<Utc>>,
    /// The latest request that named a model, when a later request did not.
    model_request: Option<RequestFrame>,
    request: Option<RequestFrame>,
    request_names_model: bool,
    first_output_at: Option<DateTime<Utc>>,
    in_progress: bool,
    session_started_at: DateTime<Utc>,
}

impl WsTurn {
    pub(super) fn new(session_started_at: DateTime<Utc>) -> Self {
        Self {
            started_at: None,
            model_request: None,
            request: None,
            request_names_model: false,
            first_output_at: None,
            in_progress: false,
            session_started_at,
        }
    }

    pub(super) fn observe_client(&mut self, text: &str, at: DateTime<Utc>) {
        let Some(probe) = probe(text) else {
            return;
        };
        self.started_at.get_or_insert(at);
        if matches!(
            probe["type"].as_str(),
            Some("response.create" | "response.append")
        ) {
            self.in_progress = true;
        }
        let names_model = probe["model"].is_string();
        if !names_model && self.request_names_model {
            self.model_request = self.request.take();
        }
        self.request_names_model = names_model;
        let text = if text.len() > MAX_REQUEST_FRAME_BYTES {
            json!({"type": probe["type"], "model": probe["model"], "truncated": true}).to_string()
        } else {
            text.to_owned()
        };
        self.request = Some(RequestFrame { text, at });
        self.first_output_at = None;
    }

    pub(super) fn observe_server(&mut self, text: &str, at: DateTime<Utc>) -> Option<ServerSignal> {
        self.started_at.get_or_insert(at);
        let probe = probe(text)?;
        match probe["type"].as_str()? {
            "codex.rate_limits" | "rate_limits.updated" => Some(ServerSignal::RateLimits),
            "response.completed" | "response.done" => Some(ServerSignal::Completed),
            // These end a turn too, but only some of them used tokens.
            "response.incomplete" | "response.failed" => {
                let used_tokens = probe["response"]["usage"].is_object();
                if !used_tokens {
                    *self = Self::new(at);
                }
                used_tokens.then_some(ServerSignal::Completed)
            }
            "error" => {
                self.in_progress = false;
                None
            }
            kind => {
                if kind.ends_with(".delta") {
                    self.first_output_at.get_or_insert(at);
                }
                None
            }
        }
    }

    /// The request frames followed by the server frame that raised a signal.
    pub(super) fn frames<'a>(&'a self, signal: &'a str, at: DateTime<Utc>) -> Vec<WsFrame<'a>> {
        self.model_request
            .iter()
            .chain(&self.request)
            .map(|frame| WsFrame {
                direction: WsDirection::ClientToServer,
                text: &frame.text,
                timestamp: frame.at,
            })
            .chain([WsFrame {
                direction: WsDirection::ServerToClient,
                text: signal,
                timestamp: at,
            }])
            .collect()
    }

    /// Whether the client waits for a response.
    pub(super) fn in_progress(&self) -> bool {
        self.in_progress
    }

    pub(super) fn started_at(&self) -> DateTime<Utc> {
        self.started_at.unwrap_or(self.session_started_at)
    }

    pub(super) fn ttft_ms(&self) -> Option<u64> {
        let waited = self.first_output_at? - self.request.as_ref()?.at;
        u64::try_from(waited.num_milliseconds()).ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_the_request_that_named_the_model_and_a_stub_of_an_oversized_one() {
        let now = Utc::now();
        let mut turn = WsTurn::new(now);
        let huge = json!({"type": "response.create", "model": "m", "input": "x".repeat(MAX_REQUEST_FRAME_BYTES)});
        turn.observe_client(&huge.to_string(), now);
        turn.observe_client(r#"{"type":"response.append"}"#, now);
        turn.observe_client(r#"{"type":"response.append"}"#, now);
        let texts: Vec<_> = turn
            .frames("{}", now)
            .iter()
            .map(|f| f.text.to_owned())
            .collect();
        assert_eq!(texts.len(), 3);
        assert_eq!(
            serde_json::from_str::<Value>(&texts[0]).ok(),
            Some(json!({"type": "response.create", "model": "m", "truncated": true}))
        );
        assert_eq!(texts[1], r#"{"type":"response.append"}"#);
        assert_eq!(texts[2], "{}");
    }

    #[test]
    fn times_the_first_delta_from_the_request() {
        let now = Utc::now();
        let mut turn = WsTurn::new(now);
        turn.observe_client(r#"{"model":"m"}"#, now);
        assert_eq!(turn.ttft_ms(), None);
        let after = |ms| now + chrono::Duration::milliseconds(ms);
        assert_eq!(
            turn.observe_server(r#"{"type":"response.created"}"#, after(5)),
            None
        );
        turn.observe_server(r#"{"type":"response.output_text.delta"}"#, after(40));
        turn.observe_server(r#"{"type":"response.output_text.delta"}"#, after(90));
        assert_eq!(turn.ttft_ms(), Some(40));
    }
}
