//! Recorded rows for proxied requests whose usage, model or price is easy to lose.

use super::test_support::Gateway;
use super::*;
use crate::types::CostBasis;
use axum::body::Bytes;
use axum::extract::ws::{Message as AxumWsMessage, WebSocketUpgrade};
use axum::http::HeaderValue;
use axum::routing::{get, post};
use serde_json::Value;

type TestResult = Result<(), Box<dyn std::error::Error>>;

fn sse(chunks: Vec<String>) -> Response {
    let stream = futures_util::stream::iter(chunks.into_iter().map(Ok::<_, std::io::Error>));
    let mut resp = Response::new(Body::from_stream(stream));
    resp.headers_mut().insert(
        "content-type",
        HeaderValue::from_static("text/event-stream"),
    );
    resp
}

#[tokio::test]
async fn service_tier_is_read_from_the_response_root() -> TestResult {
    let app = Router::new().route(
        "/v1/chat/completions",
        post(|| async {
            axum::Json(json!({
                "model": "gpt-6.3-astra", "service_tier": "priority",
                "usage": {"prompt_tokens": 1000, "completion_tokens": 100, "total_tokens": 1100}
            }))
        }),
    );
    let gw = Gateway::start(app).await?;
    gw.post_json(
        "/openai/v1/chat/completions",
        &json!({"model": "gpt-6.3-astra"}),
    )
    .await?;
    let turn = gw.turn().await?;
    assert_eq!(turn.usage.service_tier.as_deref(), Some("priority"));
    // (1000 * $8 + 100 * $40) / 1M, doubled for priority.
    let event = gw.spend().await?;
    assert!((event.cost_usd - 0.024).abs() < 1e-12);
    // The archive is stored under the same two IDs.
    assert_eq!(event.trace_id, Some(turn.trace_id));
    assert_eq!(event.details.span_id, Some(turn.span_id));
    Ok(())
}

#[tokio::test]
async fn service_tier_is_read_from_a_streamed_response_object() -> TestResult {
    let app = Router::new().route(
        "/v1/responses",
        post(|| async {
            sse(vec![
                "data: {\"type\":\"response.completed\",\"response\":{\"model\":\"gpt-6.3-astra\",\"service_tier\":\"priority\",\"usage\":{\"input_tokens\":1000,\"output_tokens\":100,\"total_tokens\":1100}}}\n\n".to_owned(),
            ])
        }),
    );
    let gw = Gateway::start(app).await?;
    gw.post_json(
        "/openai/v1/responses",
        &json!({"model": "gpt-6.3-astra", "stream": true}),
    )
    .await?;
    let turn = gw.turn().await?;
    assert_eq!(turn.usage.service_tier.as_deref(), Some("priority"));
    assert!((gw.spend().await?.cost_usd - 0.024).abs() < 1e-12);
    Ok(())
}

#[tokio::test]
async fn gemini_thinking_tokens_are_billed_as_output() -> TestResult {
    let app = Router::new().route(
        "/v1beta/{*rest}",
        post(|| async {
            axum::Json(json!({
                "modelVersion": "gemini-4-neon",
                "usageMetadata": {"promptTokenCount": 1000, "candidatesTokenCount": 100,
                    "thoughtsTokenCount": 900, "totalTokenCount": 2000}
            }))
        }),
    );
    let gw = Gateway::start(app).await?;
    gw.post_json(
        "/google/v1beta/models/gemini-4-neon:generateContent",
        &json!({}),
    )
    .await?;
    let turn = gw.turn().await?;
    assert_eq!(turn.usage.output_tokens, 1000);
    assert_eq!(turn.usage.reasoning_tokens, 900);
    // (1000 * $3 + 1000 * $15) / 1M
    assert!((gw.spend().await?.cost_usd - 0.018).abs() < 1e-12);
    Ok(())
}

#[tokio::test]
async fn usage_after_the_archive_cap_is_still_recorded() -> TestResult {
    let app = Router::new().route(
        "/v1/chat/completions",
        post(|| async {
            let delta = format!(
                "data: {{\"model\":\"gpt-6-luna\",\"choices\":[{{\"delta\":{{\"content\":\"{}\"}}}}]}}\n\n",
                "x".repeat(64 * 1024)
            );
            let mut chunks = vec![delta; 40];
            chunks.push("data: {\"model\":\"gpt-6-luna\",\"choices\":[],\"usage\":{\"prompt_tokens\":1000,\"completion_tokens\":500,\"total_tokens\":1500}}\n\ndata: [DONE]\n\n".to_owned());
            sse(chunks)
        }),
    );
    let gw = Gateway::start(app).await?;
    let body = gw
        .post_json(
            "/openai/v1/chat/completions",
            &json!({"model": "gpt-6-luna", "stream": true}),
        )
        .await?;
    assert!(body.len() > 2 * 1024 * 1024 && body.ends_with("data: [DONE]\n\n"));
    let turn = gw.turn().await?;
    assert_eq!(turn.usage.output_tokens, 500);
    assert!((gw.spend().await?.cost_usd - 0.000_35).abs() < 1e-12);
    Ok(())
}

const MULTIPART: &str = "multipart/form-data; boundary=XbX";

fn transcription_form(model: &str) -> Vec<u8> {
    format!(
        "--XbX\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.wav\"\r\nContent-Type: audio/wav\r\n\r\nRIFFdata\r\n--XbX\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\n{model}\r\n--XbX--\r\n"
    )
    .into_bytes()
}

fn transcription_upstream() -> Router {
    Router::new().route(
        "/v1/audio/transcriptions",
        post(|body: Bytes| async move {
            let sent = String::from_utf8_lossy(&body).into_owned();
            axum::Json(json!({"text": "hello", "duration": 36.0, "echo": sent}))
        }),
    )
}

#[tokio::test]
async fn multipart_model_is_checked_against_the_key_acl() -> TestResult {
    let gw = Gateway::start_for_models(transcription_upstream(), &["gpt-4o-transcribe"]).await?;
    let denied = gw
        .post(
            "/openai/v1/audio/transcriptions",
            MULTIPART,
            transcription_form("whisper-1"),
        )
        .await?;
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);
    let allowed = gw
        .post(
            "/openai/v1/audio/transcriptions",
            MULTIPART,
            transcription_form("gpt-4o-transcribe"),
        )
        .await?;
    assert_eq!(allowed.status(), StatusCode::OK);
    let _ = allowed.bytes().await?;
    let turn = gw.turn().await?;
    assert_eq!(turn.model, "gpt-4o-transcribe");
    assert_eq!(turn.operation, "audio.transcriptions");
    Ok(())
}

#[tokio::test]
async fn multipart_model_alias_is_rewritten_for_the_upstream() -> TestResult {
    let gw = Gateway::start(transcription_upstream()).await?;
    gw.alias("ears", "gpt-4o-transcribe").await?;
    let resp = gw
        .post(
            "/openai/v1/audio/transcriptions",
            MULTIPART,
            transcription_form("ears"),
        )
        .await?;
    let body: Value = serde_json::from_slice(&resp.bytes().await?)?;
    let expected = transcription_form("gpt-4o-transcribe");
    assert_eq!(
        body["echo"].as_str().map(str::as_bytes),
        Some(expected.as_slice())
    );
    Ok(())
}

#[tokio::test]
async fn multipart_model_kill_switch_applies() -> TestResult {
    let gw = Gateway::start(transcription_upstream()).await?;
    gw.kill_model("gpt-4o-transcribe").await?;
    let resp = gw
        .post(
            "/openai/v1/audio/transcriptions",
            MULTIPART,
            transcription_form("gpt-4o-transcribe"),
        )
        .await?;
    assert_eq!(resp.status(), StatusCode::FORBIDDEN);
    Ok(())
}

#[tokio::test]
async fn operations_are_named_after_the_endpoint() -> TestResult {
    let ok = || async { axum::Json(json!({})) };
    let app = Router::new()
        .route("/v1/audio/speech", post(ok))
        .route("/v1/moderations", post(ok))
        .route("/v1/images/generations", post(ok))
        .route("/v1/models", get(ok));
    let gw = Gateway::start(app).await?;
    let mut seen = Vec::new();
    for path in ["audio/speech", "moderations", "images/generations"] {
        gw.post_json(&format!("/openai/v1/{path}"), &json!({"model": "m"}))
            .await?;
        seen.push(gw.turn().await?.operation);
    }
    gw.get("/openai/v1/models").await?;
    seen.push(gw.turn().await?.operation);
    assert_eq!(seen, ["audio.speech", "moderations", "images", "models"]);
    Ok(())
}

#[tokio::test]
async fn support_moderation_records_no_customer_payload() -> TestResult {
    let marker = "synthetic support content";
    let app = Router::new().route(
        "/v1/moderations",
        post(|axum::Json(input): axum::Json<Value>| async move { axum::Json(input) }),
    );
    let gw = Gateway::start(app).await?;
    gw.set_workload("support-moderation").await;
    let response = gw
        .post_json(
            "/openai/v1/moderations",
            &json!({"model": "omni-moderation-latest", "input": marker}),
        )
        .await?;
    assert_eq!(serde_json::from_str::<Value>(&response)?["input"], marker);
    let turn = gw.turn().await?;
    assert_eq!(turn.operation, "moderations");
    assert!(turn.request_body.is_null());
    assert_eq!(turn.response_body["raw_bytes"], 0);
    assert!(turn.request_headers.is_empty());
    assert!(turn.response_headers.is_empty());
    let denied = gw
        .post(
            "/openai/v1/responses",
            "application/json",
            br#"{"model":"omni-moderation-latest","input":"synthetic support content"}"#.to_vec(),
        )
        .await?;
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);
    Ok(())
}

#[tokio::test]
async fn cost_basis_says_whether_a_price_was_expected() -> TestResult {
    let ok = || async { axum::Json(json!({"usage": {"input_tokens": 5}})) };
    let failed = || async { (StatusCode::BAD_REQUEST, axum::Json(json!({"error": {}}))) };
    let app = Router::new()
        .route(
            "/v1/models",
            get(|| async { axum::Json(json!({"data": []})) }),
        )
        .route("/v1/responses", post(ok))
        .route("/v1/embeddings", post(failed));
    let gw = Gateway::start(app).await?;
    gw.get("/openai/v1/models").await?;
    assert_eq!(gw.spend().await?.cost_basis, Some(CostBasis::NotApplicable));
    let _ = gw.turn().await?;
    gw.post_json("/openai/v1/embeddings", &json!({"model": "gpt-6-luna"}))
        .await?;
    assert_eq!(gw.turn().await?.cost_basis, Some(CostBasis::NotApplicable));
    gw.post_json("/openai/v1/responses", &json!({"model": "not-in-catalog"}))
        .await?;
    assert_eq!(gw.turn().await?.cost_basis, Some(CostBasis::Unknown));
    Ok(())
}

#[tokio::test]
async fn a_restricted_key_cannot_hide_its_model_in_an_unreadable_form() -> TestResult {
    let gw = Gateway::start_for_models(transcription_upstream(), &["gpt-4o-transcribe"]).await?;
    let mut form = transcription_form("whisper-1");
    form.truncate(form.len() - 4);
    let resp = gw
        .post("/openai/v1/audio/transcriptions", MULTIPART, form.clone())
        .await?;
    assert_eq!(resp.status(), StatusCode::FORBIDDEN);
    assert_eq!(gw.rejection_reasons().await, ["model_denied"]);

    let open = Gateway::start(transcription_upstream()).await?;
    let resp = open
        .post("/openai/v1/audio/transcriptions", MULTIPART, form)
        .await?;
    assert_eq!(resp.status(), StatusCode::OK);
    Ok(())
}

#[tokio::test]
async fn realtime_alias_to_another_provider_is_refused() -> TestResult {
    let gw = Gateway::start(Router::new()).await?;
    gw.alias_to("voice", Provider::Google, "gemini-4-neon")
        .await?;
    let refused = gw.realtime_first_text("?model=voice").await;
    assert!(refused.is_err_and(|err| err.to_string().contains("400")));
    Ok(())
}

#[tokio::test]
async fn realtime_alias_reaches_the_upstream_as_the_resolved_model() -> TestResult {
    let app = Router::new().route(
        "/v1/realtime",
        get(|uri: axum::http::Uri, ws: WebSocketUpgrade| async move {
            let query = uri.query().unwrap_or_default().to_owned();
            ws.on_upgrade(move |mut socket| async move {
                let _ = socket.send(AxumWsMessage::Text(query.into())).await;
            })
        }),
    );
    let gw = Gateway::start(app).await?;
    gw.alias("voice", "gpt-realtime-2.1").await?;
    assert_eq!(
        gw.realtime_first_text("?intent=x&model=voice&a=b").await?,
        "intent=x&model=gpt-realtime-2.1&a=b"
    );
    assert_eq!(gw.turn().await?.model, "gpt-realtime-2.1");
    Ok(())
}

#[tokio::test]
async fn budget_rejection_reason_is_a_fixed_label() -> TestResult {
    let gw = Gateway::start(Router::new()).await?;
    gw.set_daily_budget(0.0).await?;
    let resp = gw
        .post(
            "/openai/v1/responses",
            "application/json",
            br#"{"model":"gpt-6-luna"}"#.to_vec(),
        )
        .await?;
    assert_eq!(resp.status(), StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(gw.rejection_reasons().await, ["budget_daily"]);
    Ok(())
}
