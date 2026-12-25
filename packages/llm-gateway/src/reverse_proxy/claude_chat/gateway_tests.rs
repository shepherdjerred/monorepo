//! Chat completions sent through a gateway to a mock Claude.

use super::super::FALLBACK_HEADER;
use super::super::test_support::Gateway;
use super::tests::{EVENTS, HAIKU, TestResult, chunks, hello};
use super::*;
use crate::types::{CostBasis, Provider};
use axum::Router;
use axum::http::HeaderMap;
use axum::routing::post;
use serde_json::{Value, json};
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
            if body["metadata"]["user_id"] == "unreadable" {
                let answer =
                    json!({"content": "?", "usage": {"input_tokens": 1000, "output_tokens": 50}});
                return (200, "application/json", answer.to_string());
            }
            if body["metadata"]["user_id"] == "unreadable, no usage" {
                return (200, "application/json", json!({"content": "?"}).to_string());
            }
            if body["metadata"]["user_id"] == "too long" {
                let answer = json!({"content": [{"type": "text", "text": "x".repeat(5 << 20)}],
                    "usage": {"input_tokens": 1000, "output_tokens": 50}});
                return (200, "application/json", answer.to_string());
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
    let chunks = chunks(answer.as_bytes())?;
    assert_eq!(chunks.len(), 2);
    assert_eq!(chunks[1]["error"]["message"], "Claude's stream ended early");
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
        (Provider::Openai, "gpt-6-luna"),
        (Provider::Anthropic, HAIKU),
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

#[tokio::test]
async fn an_unreadable_answer_is_charged_and_recorded_with_the_status_the_client_got() -> TestResult
{
    for (user, tokens, basis) in [
        ("unreadable", (1000, 50), CostBasis::Catalog),
        // Claude did answer, so the missing price must stay visible.
        ("unreadable, no usage", (0, 0), CostBasis::Unknown),
    ] {
        let (app, _) = claude();
        let gw = Gateway::start(app).await?;
        let request = hello(&json!({"user": user})).to_string();
        let resp = gw
            .post("/v1/chat/completions", "application/json", request.into())
            .await?;
        assert_eq!(resp.status(), StatusCode::BAD_GATEWAY, "{user}");
        let spend = gw.spend().await?;
        assert_eq!(spend.status_code, 502, "{user}");
        let usage = &spend.usage;
        assert_eq!((usage.input_tokens, usage.output_tokens), tokens, "{user}");
        assert_eq!(spend.cost_basis, Some(basis), "{user}");
        assert_eq!(spend.cost_usd > 0.0, usage.input_tokens > 0, "{user}");
        assert_eq!(gw.spend_event_count().await, 1, "{user}");
    }
    Ok(())
}

/// Claude, with Groq behind it. Groq fails a request whose `seed` is 2.
async fn claude_then_groq(
    start: impl AsyncFnOnce(Router) -> Result<Gateway, Box<dyn std::error::Error>>,
) -> Result<(Gateway, Seen), Box<dyn std::error::Error>> {
    let (claude, seen) = claude();
    let groq = |axum::Json(body): axum::Json<Value>| async move {
        let status = if body["seed"] == 2 { 503 } else { 200 };
        let answer = json!({"model": body["model"], "choices": []});
        let status = StatusCode::from_u16(status).unwrap_or_default();
        (status, axum::Json(answer))
    };
    let gw = start(claude.route("/openai/v1/chat/completions", post(groq))).await?;
    let targets = [
        (Provider::Anthropic, HAIKU),
        (Provider::Groq, "openai/gpt-oss-120b"),
    ];
    gw.alias_with_fallbacks("fast", &targets).await?;
    Ok((gw, seen))
}

/// The status, who stood in for Claude, and the body.
async fn ask_fast(
    gw: &Gateway,
    path: &str,
    extra: &Value,
) -> Result<(u16, Option<String>, String), Box<dyn std::error::Error>> {
    let mut request = hello(extra);
    request["model"] = json!("fast");
    let resp = gw
        .post(path, "application/json", request.to_string().into())
        .await?;
    let stand_in = match resp.headers().get(FALLBACK_HEADER) {
        Some(target) => Some(target.to_str()?.to_owned()),
        None => None,
    };
    Ok((resp.status().as_u16(), stand_in, resp.text().await?))
}

const CHAT: &str = "/v1/chat/completions";

#[tokio::test]
async fn a_request_claude_cannot_take_goes_to_its_fallbacks() -> TestResult {
    let (gw, seen) = claude_then_groq(Gateway::start).await?;
    // More than the breaker allows, yet none of them says anything about Claude's health.
    for _ in 0..6 {
        let (status, stand_in, body) = ask_fast(&gw, CHAT, &json!({"seed": 1})).await?;
        assert_eq!(status, 200, "{body}");
        assert_eq!(stand_in.as_deref(), Some("groq/openai/gpt-oss-120b"));
    }
    assert_eq!(
        gw.fallback_attempts().await,
        ["groq: served (unsupported)"; 6]
    );
    assert!(seen.lock().map_err(|_| "poisoned")?.is_empty());

    let (status, stand_in, _) = ask_fast(&gw, CHAT, &json!({})).await?;
    assert_eq!((status, stand_in), (200, None));
    assert_eq!(seen.lock().map_err(|_| "poisoned")?.len(), 1);
    Ok(())
}

#[tokio::test]
async fn an_answer_that_is_too_long_is_charged_and_not_asked_for_again() -> TestResult {
    let (gw, seen) = claude_then_groq(Gateway::start).await?;
    let mut request = hello(&json!({"user": "too long"}));
    request["model"] = json!("fast");
    let resp = gw
        .post(CHAT, "application/json", request.to_string().into())
        .await?;
    assert_eq!(resp.status(), StatusCode::BAD_GATEWAY);
    assert_eq!(resp.headers()["x-should-retry"], "false");
    assert!(resp.text().await?.contains("too long to translate"));
    assert_eq!(seen.lock().map_err(|_| "poisoned")?.len(), 1);
    assert!(gw.fallback_attempts().await.is_empty());

    let spend = gw.spend().await?;
    assert_eq!(spend.status_code, 502);
    let usage = &spend.usage;
    assert_eq!((usage.input_tokens, usage.output_tokens), (1000, 50));
    assert!(spend.cost_usd > 0.0);
    assert_eq!(gw.spend_event_count().await, 1);
    Ok(())
}

#[tokio::test]
async fn the_caller_learns_what_claude_lacks_when_nobody_can_stand_in() -> TestResult {
    let (gw, seen) = claude_then_groq(Gateway::start).await?;
    let (status, stand_in, body) = ask_fast(&gw, CHAT, &json!({"seed": 2})).await?;
    assert_eq!((status, stand_in), (400, None));
    assert!(body.contains("'seed'"), "{body}");
    assert_eq!(gw.fallback_attempts().await, ["groq: failed (unsupported)"]);
    assert!(seen.lock().map_err(|_| "poisoned")?.is_empty());
    Ok(())
}

#[tokio::test]
async fn fallbacks_do_not_hide_a_missing_key_or_an_endpoint_claude_lacks() -> TestResult {
    let seed = json!({"seed": 1});
    let (gw, _) = claude_then_groq(async |app| {
        Gateway::start_with(app, |config| config.upstream_keys.anthropic = None).await
    })
    .await?;
    let (status, stand_in, body) = ask_fast(&gw, CHAT, &seed).await?;
    assert!(status >= 500 && stand_in.is_none(), "{status}: {body}");
    assert!(gw.fallback_attempts().await.is_empty());

    let (gw, _) = claude_then_groq(Gateway::start).await?;
    let (status, stand_in, _) = ask_fast(&gw, "/v1/responses", &seed).await?;
    assert_eq!((status, stand_in), (400, None));
    assert!(gw.fallback_attempts().await.is_empty());
    Ok(())
}
