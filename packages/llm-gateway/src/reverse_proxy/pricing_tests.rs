//! Recorded cost of requests that are not plain text turns.

use super::test_support::Gateway;
use super::*;
use crate::types::CostBasis;
use axum::body::Bytes;
use axum::routing::post;
use serde_json::Value;

type TestResult = Result<(), Box<dyn std::error::Error>>;

#[tokio::test]
async fn decisions_bill_cached_and_written_input_and_no_output() -> TestResult {
    let app = Router::new().route(
        "/v1/decisions",
        post(|| async {
            axum::Json(json!({
                "model": "gpt-6-luna", "answers": [],
                "usage": {"input_tokens": 1000,
                    "input_tokens_details": {"cached_tokens": 200, "cache_write_tokens": 300},
                    "output_tokens": 50, "total_tokens": 1050}
            }))
        }),
    );
    let gw = Gateway::start(app).await?;
    gw.post_json("/openai/v1/decisions", &json!({"model": "gpt-6-luna"}))
        .await?;
    let turn = gw.turn().await?;
    assert_eq!(turn.operation, "decisions");
    assert_eq!(turn.usage.cache_write_tokens, 300);
    // (500 * $0.10 + 200 * $0.01 + 300 * $0.125) / 1M, output free.
    assert!((gw.spend().await?.cost_usd - 0.000_089_5).abs() < 1e-15);
    Ok(())
}

#[tokio::test]
async fn generated_images_are_priced_per_image() -> TestResult {
    let app = Router::new().route(
        "/v1beta/{*rest}",
        post(|| async {
            axum::Json(json!({
                "modelVersion": "gemini-2.5-flash-image",
                "candidates": [{"content": {"parts": [
                    {"text": "two pictures"},
                    {"inlineData": {"mimeType": "image/png", "data": "AAAA"}},
                    {"inlineData": {"mimeType": "image/png", "data": "BBBB"}}]}}],
                "usageMetadata": {"promptTokenCount": 1000, "candidatesTokenCount": 2580, "totalTokenCount": 3580}
            }))
        }),
    );
    let gw = Gateway::start(app).await?;
    gw.post_json(
        "/google/v1beta/models/gemini-2.5-flash-image:generateContent",
        &json!({}),
    )
    .await?;
    // 2 * $0.039 + 1000 * $0.30 / 1M
    assert!((gw.spend().await?.cost_usd - 0.0783).abs() < 1e-12);
    Ok(())
}

#[tokio::test]
async fn complimentary_tier_costs_nothing_and_keeps_its_catalog_price() -> TestResult {
    let app = Router::new().route(
        "/v1/responses",
        post(|| async {
            axum::Json(json!({
                "model": "gpt-6-luna", "service_tier": "incentivized-tier",
                "usage": {"input_tokens": 1000, "output_tokens": 500, "total_tokens": 1500}
            }))
        }),
    );
    let gw = Gateway::start(app).await?;
    gw.post_json("/openai/v1/responses", &json!({"model": "gpt-6-luna"}))
        .await?;
    let event = gw.spend().await?;
    let gross = (1000.0 * 0.1 + 500.0 * 0.5) / 1e6;
    let recorded = event.details.gross_catalog_cost_usd.unwrap_or_default();
    assert!(event.cost_usd.abs() < 1e-15);
    assert!((recorded - gross).abs() < 1e-15);
    assert!((event.details.complimentary_discount_usd - gross).abs() < 1e-15);
    assert_eq!(event.cost_basis, Some(CostBasis::Catalog));
    Ok(())
}

/// A gateway whose upstream answers in `tier`, for a model priced for flex but not for priority.
async fn tiered_gateway(tier: &'static str) -> Result<Gateway, Box<dyn std::error::Error>> {
    let app = Router::new().route(
        "/v1/responses",
        post(move || async move {
            axum::Json(json!({"model": "m", "service_tier": tier,
                "usage": {"input_tokens": 1000, "output_tokens": 100, "total_tokens": 1100}}))
        }),
    );
    let catalog = ModelCatalog::from_json_str(
        &json!({"m": {"id": "m", "provider": "openai", "displayName": "M", "status": "current",
            "pricing": {"modality": "text", "input": 10.0, "output": 100.0,
                "serviceTierMultipliers": {"flex": 0.5}}}})
        .to_string(),
    )?;
    Gateway::start_with_catalog(app, catalog).await
}

#[tokio::test]
async fn a_tier_without_a_multiplier_is_priced_at_the_standard_rate() -> TestResult {
    for (tier, cost) in [("flex", 0.01), ("priority", 0.02), ("standard", 0.02)] {
        let gw = tiered_gateway(tier).await?;
        gw.post_json("/openai/v1/responses", &json!({"model": "m"}))
            .await?;
        let event = gw.spend().await?;
        assert!((event.cost_usd - cost).abs() < 1e-12, "{tier}");
        assert_eq!(event.cost_basis, Some(CostBasis::Catalog), "{tier}");
        assert_eq!(event.usage.service_tier.as_deref(), Some(tier));
    }
    Ok(())
}

#[tokio::test]
async fn a_tier_without_a_multiplier_still_consumes_budget() -> TestResult {
    let gw = tiered_gateway("priority").await?;
    gw.set_daily_budget(0.015).await?;
    let body = br#"{"model":"m"}"#;
    let first = gw
        .post("/openai/v1/responses", "application/json", body.to_vec())
        .await?;
    assert_eq!(first.status(), StatusCode::OK);
    let _ = first.bytes().await?;
    let _ = gw.spend().await?;
    let second = gw
        .post("/openai/v1/responses", "application/json", body.to_vec())
        .await?;
    assert_eq!(second.status(), StatusCode::TOO_MANY_REQUESTS);
    Ok(())
}

/// A catalog with one model of each audio modality, priced as the published models are.
fn audio_catalog() -> Result<ModelCatalog, GatewayError> {
    let entry = |id: &str, pricing: Value| {
        json!({"id": id, "provider": "openai", "displayName": id, "status": "current",
            "pricing": pricing})
    };
    ModelCatalog::from_json_str(
        &json!({
            "ears": entry("ears", json!({"modality": "audio_duration", "perHourUsd": 0.36})),
            "mouth": entry("mouth", json!({"modality": "audio_generation",
                "textInputPerMillionTokens": 0.6, "audioOutputPerMillionTokens": 12})),
            "guard": entry("guard", json!({"modality": "free"})),
        })
        .to_string(),
    )
}

fn upload(audio: &[u8]) -> Vec<u8> {
    [
        &b"--XbX\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\nears\r\n"[..],
        b"--XbX\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.wav\"\r\n\r\n",
        audio,
        b"\r\n--XbX--\r\n",
    ]
    .concat()
}

// Upstreams that take an upload read it, as providers do. Answering without reading closes the
// connection mid-upload, which the gateway reports as a 502.
#[tokio::test]
async fn transcriptions_are_priced_by_reported_or_measured_duration() -> TestResult {
    let app = Router::new()
        .route(
            "/v1/audio/transcriptions",
            post(|_upload: Bytes| async { axum::Json(json!({"text": "hello"})) }),
        )
        .route(
            "/v1/audio/translations",
            post(|_upload: Bytes| async { axum::Json(json!({"text": "hello", "duration": 72.0})) }),
        );
    let gw = Gateway::start_with_catalog(app, audio_catalog()?).await?;
    for (path, seconds) in [("transcriptions", 36.0), ("translations", 72.0)] {
        let resp = gw
            .post(
                &format!("/openai/v1/audio/{path}"),
                "multipart/form-data; boundary=XbX",
                upload(&audio_length::silent_wav(36)),
            )
            .await?;
        let _ = resp.bytes().await?;
        let turn = gw.turn().await?;
        assert_eq!(turn.usage.audio_duration_seconds, Some(seconds));
        assert_eq!(turn.cost_basis, Some(CostBasis::Catalog));
        let expected = seconds / 3600.0 * 0.36;
        assert!((gw.spend().await?.cost_usd - expected).abs() < 1e-12);
    }
    Ok(())
}

#[tokio::test]
async fn a_refused_upload_is_not_charged_for_its_length() -> TestResult {
    let app = Router::new().route(
        "/v1/audio/transcriptions",
        post(|_upload: Bytes| async {
            (StatusCode::BAD_REQUEST, axum::Json(json!({"error": {}})))
        }),
    );
    let gw = Gateway::start_with_catalog(app, audio_catalog()?).await?;
    let form = upload(&audio_length::silent_wav(36));
    let resp = gw
        .post(
            "/openai/v1/audio/transcriptions",
            "multipart/form-data; boundary=XbX",
            form,
        )
        .await?;
    let _ = resp.bytes().await?;
    let event = gw.spend().await?;
    assert_eq!(event.cost_basis, Some(CostBasis::NotApplicable));
    assert!(event.cost_usd.abs() < 1e-15);
    Ok(())
}

#[tokio::test]
async fn speech_is_priced_from_streamed_usage_and_unknown_without_it() -> TestResult {
    let app = Router::new().route(
        "/v1/audio/speech",
        post(|axum::Json(body): axum::Json<Value>| async move {
            if body["stream_format"] == "sse" {
                (
                    [("content-type", "text/event-stream")],
                    "data: {\"type\":\"speech.audio.delta\",\"audio\":\"AA\"}\n\ndata: {\"type\":\"speech.audio.done\",\"usage\":{\"input_tokens\":100,\"output_tokens\":1000,\"total_tokens\":1100}}\n\n",
                )
            } else {
                ([("content-type", "audio/pcm")], "data: pcm")
            }
        }),
    );
    let gw = Gateway::start_with_catalog(app, audio_catalog()?).await?;
    let mut body = json!({"model": "mouth", "input": "h\u{e9}llo", "stream_format": "sse"});
    gw.post_json("/openai/v1/audio/speech", &body).await?;
    let turn = gw.turn().await?;
    assert_eq!(turn.usage.input_chars, 5);
    assert!(turn.ttft_ms.is_some());
    assert!((gw.spend().await?.cost_usd - 0.012_06).abs() < 1e-12);

    body["stream_format"] = json!("audio");
    gw.post_json("/openai/v1/audio/speech", &body).await?;
    assert_eq!(gw.turn().await?.cost_basis, Some(CostBasis::Unknown));
    Ok(())
}

#[tokio::test]
async fn moderation_is_free_rather_than_unknown() -> TestResult {
    let app = Router::new().route(
        "/v1/moderations",
        post(|| async { axum::Json(json!({"model": "guard", "results": []})) }),
    );
    let gw = Gateway::start_with_catalog(app, audio_catalog()?).await?;
    gw.post_json("/openai/v1/moderations", &json!({"model": "guard"}))
        .await?;
    let event = gw.spend().await?;
    assert_eq!(event.cost_basis, Some(CostBasis::Catalog));
    assert!(event.cost_usd.abs() < 1e-15);
    Ok(())
}
