//! Chat completions sent through a gateway to a mock Claude.

use super::super::FALLBACK_HEADER;
use super::super::test_support::Gateway;
use super::tests::{EVENTS, HAIKU, TestResult, chunks, hello};
use super::*;
use crate::types::CostBasis;
use axum::Router;
use axum::http::HeaderMap;
use axum::routing::post;
use serde_json::json;
use std::sync::{Arc, Mutex};

type Seen = Arc<Mutex<Vec<(HeaderMap, Value)>>>;

/// What the API answers to a request some models refuse.
fn model_refusal(body: &Value) -> Option<&'static str> {
    if body["thinking"]["type"] == "disabled" {
        Some("\"thinking.type.disabled\" is not supported for this model.")
    } else if body["tool_choice"]["type"] == "any" {
        Some("tool_choice: this model does not support forced tool use.")
    } else {
        None
    }
}

/// Claude, streaming when asked to, overloaded when asked for `overload`.
fn claude() -> (Router, Seen) {
    let seen = Seen::default();
    let log = seen.clone();
    let answer = move |headers: HeaderMap, axum::Json(body): axum::Json<Value>| {
        if let Ok(mut log) = log.lock() {
            log.push((headers, body.clone()));
        }
        async move {
            if body["metadata"]["user_id"] == "overload" {
                let error = json!({"type": "error", "error": {
                    "type": "overloaded_error", "message": "Overloaded"
                }});
                return (529, "application/json", error.to_string());
            }
            if let Some(message) = model_refusal(&body) {
                let error = json!({"type": "error", "error": {
                    "type": "invalid_request_error", "message": message
                }});
                return (400, "application/json", error.to_string());
            }
            if body["metadata"]["user_id"] == "cut" {
                let (part, _) = EVENTS.split_once("event: ping").unwrap_or_default();
                return (200, "text/event-stream", part.to_owned());
            }
            if body["stream"] == true {
                return (200, "text/event-stream", EVENTS.to_owned());
            }
            let message = json!({
                "id": "msg_1", "type": "message", "role": "assistant",
                "model": "claude-haiku-4-5-20251001", "stop_reason": "end_turn",
                "content": [{"type": "text", "text": "Hello"}],
                "usage": {"input_tokens": 1000, "cache_read_input_tokens": 4000, "output_tokens": 50}
            });
            (200, "application/json", message.to_string())
        }
    };
    let handler = move |headers, body| {
        let answer = answer(headers, body);
        async move {
            let (status, kind, body) = answer.await;
            let status = StatusCode::from_u16(status).unwrap_or_default();
            (status, [("content-type", kind)], body)
        }
    };
    let app = Router::new()
        .route("/v1/messages", post(handler))
        .fallback(|| async { StatusCode::SERVICE_UNAVAILABLE });
    (app, seen)
}

#[tokio::test]
async fn claude_serves_chat_completions_and_is_priced_with_its_cache() -> TestResult {
    let (app, seen) = claude();
    let gw = Gateway::start(app).await?;
    let mut costs = Vec::new();
    for stream in [false, true] {
        let request = hello(&json!({
            "stream": stream, "stream_options": {"include_usage": true}
        }));
        let request = serde_json::to_vec(&request)?;
        let resp = gw
            .post("/v1/chat/completions", "application/json", request)
            .await?;
        assert_eq!(resp.status(), StatusCode::OK);
        let kind = resp.headers()["content-type"].to_str()?.to_owned();
        let body = resp.bytes().await?;
        let usage = if stream {
            assert_eq!(kind, "text/event-stream");
            let last = chunks(&body)?.pop().ok_or("no chunks")?;
            last["usage"].clone()
        } else {
            assert_eq!(kind, "application/json");
            let answer: Value = serde_json::from_slice(&body)?;
            assert_eq!(answer["choices"][0]["message"]["content"], "Hello");
            answer["usage"].clone()
        };
        assert_eq!(usage["prompt_tokens_details"]["cached_tokens"], 4000);

        let turn = gw.turn().await?;
        assert_eq!(turn.usage.cache_read_tokens, 4000);
        assert_eq!(turn.usage.output_tokens, 50);
        assert_eq!(turn.cost_basis, Some(CostBasis::Catalog));
        assert_eq!(turn.request_body["max_tokens"], 64_000);
        costs.push(turn.catalog_cost_usd);
    }
    assert!(costs[0].is_some_and(|cost| cost > 0.0));
    assert_eq!(costs[0], costs[1]);
    let log = seen.lock().map_err(|_| "poisoned")?;
    let headers = &log[0].0;
    assert_eq!(headers["x-api-key"], "sk-ant-real");
    assert_eq!(headers["anthropic-version"], ANTHROPIC_VERSION);
    assert!(headers.get("authorization").is_none());
    Ok(())
}

#[tokio::test]
async fn claude_errors_and_refused_requests_arrive_in_openai_format() -> TestResult {
    let (app, seen) = claude();
    let gw = Gateway::start(app).await?;
    let send = async |extra: Value| -> Result<_, Box<dyn std::error::Error>> {
        let request = serde_json::to_vec(&hello(&extra))?;
        let resp = gw
            .post("/v1/chat/completions", "application/json", request)
            .await?;
        Ok((resp.status().as_u16(), resp.json::<Value>().await?))
    };
    let (status, body) = send(json!({"user": "overload", "stream": true})).await?;
    assert_eq!(status, 529);
    assert_eq!(body["error"]["type"], "overloaded_error");
    assert_eq!(body["error"]["message"], "Overloaded");
    let (status, body) = send(json!({"seed": 1})).await?;
    assert_eq!(status, 400);
    assert!(body["error"]["message"].to_string().contains("'seed'"));
    assert_eq!(seen.lock().map_err(|_| "poisoned")?.len(), 1);

    // Only some models take these, so Anthropic decides and its own words reach the caller.
    let tools = json!([{"type": "function", "function": {"name": "f"}}]);
    for (request, message) in [
        (
            json!({"reasoning_effort": "none"}),
            "\"thinking.type.disabled\" is not supported for this model.",
        ),
        (
            json!({"tools": tools, "tool_choice": "required", "stream": true}),
            "tool_choice: this model does not support forced tool use.",
        ),
    ] {
        let (status, body) = send(request).await?;
        assert_eq!(status, 400);
        let expected = json!({"error": {
            "message": message, "type": "invalid_request_error", "param": null, "code": null
        }});
        assert_eq!(body, expected);
    }
    Ok(())
}

#[tokio::test]
async fn a_stream_that_stops_early_is_not_marked_done_and_is_still_charged() -> TestResult {
    let (app, _) = claude();
    let gw = Gateway::start(app).await?;
    let request = hello(&json!({"stream": true, "user": "cut"}));
    let answer = gw.post_json("/v1/chat/completions", &request).await?;
    assert_eq!(chunks(answer.as_bytes())?.len(), 1);
    assert!(!answer.contains("[DONE]"));

    let spend = gw.spend().await?;
    let usage = &spend.usage;
    assert_eq!((usage.input_tokens, usage.cache_read_tokens), (1000, 4000));
    assert_eq!(usage.output_tokens, 1);
    assert_eq!(spend.cost_basis, Some(CostBasis::Catalog));
    assert!(spend.cost_usd > 0.0);
    assert_eq!(gw.spend_event_count().await, 1);
    Ok(())
}

#[tokio::test]
async fn claude_can_stand_in_for_openai_unless_the_request_cannot_be_translated() -> TestResult {
    let (app, seen) = claude();
    let gw = Gateway::start(app).await?;
    let targets = [
        (crate::types::Provider::Openai, "gpt-6-luna"),
        (crate::types::Provider::Anthropic, HAIKU),
    ];
    gw.alias_with_fallbacks("fast", &targets).await?;
    let ask = async |extra: Value| {
        let mut request = hello(&extra);
        request["model"] = json!("fast");
        gw.post(
            "/openai/v1/chat/completions",
            "application/json",
            request.to_string().into_bytes(),
        )
        .await
    };
    let resp = ask(json!({})).await?;
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        resp.headers()[FALLBACK_HEADER],
        format!("anthropic/{HAIKU}")
    );
    let resp = ask(json!({"seed": 1})).await?;
    assert_eq!(resp.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(
        gw.fallback_attempts().await,
        [
            "anthropic: served (http_503)",
            "anthropic: unsupported (http_503)"
        ]
    );
    let log = seen.lock().map_err(|_| "poisoned")?;
    assert_eq!(log.len(), 1);
    assert_eq!(log[0].1["model"], HAIKU);
    Ok(())
}
