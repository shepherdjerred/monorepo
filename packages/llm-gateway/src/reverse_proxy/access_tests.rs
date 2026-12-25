//! Which requests run a model: only those create spend, and all of them must name one.

use super::test_support::Gateway;
use super::*;
use crate::types::CostBasis;
use axum::extract::ws::{Message as AxumWsMessage, WebSocketUpgrade};
use axum::routing::get;

type TestResult = Result<(), Box<dyn std::error::Error>>;

/// Answers everything with a finished response, as retrieving a stored one does.
fn stored_response() -> Router {
    Router::new().fallback(|| async {
        axum::Json(json!({
            "id": "r_1", "model": "gpt-6-luna",
            "usage": {"input_tokens": 1000, "output_tokens": 500, "total_tokens": 1500}
        }))
    })
}

#[tokio::test]
async fn only_the_request_that_ran_a_model_is_charged() -> TestResult {
    let gw = Gateway::start(stored_response()).await?;
    let body = json!({"model": "gpt-6-luna"});
    for path in [
        "responses",
        "responses/compact",
        "chat/completions",
        "responses?x=/r_1/cancel",
        "responses%3Fx=/r_1/cancel",
        "files/%2E%2E/responses",
    ] {
        gw.post_json(&format!("/openai/v1/{path}"), &body).await?;
        let turn = gw.turn().await?;
        assert_eq!(turn.cost_basis, Some(CostBasis::Catalog), "{path}");
        assert_eq!(turn.usage.output_tokens, 500, "{path}");
    }
    for path in ["responses/r_1", "chat/completions/c_1", "batches/b_1"] {
        gw.get(&format!("/openai/v1/{path}")).await?;
        assert_not_charged(&gw, path).await?;
    }
    for path in ["responses/r_1/cancel", "chat/completions/c_1"] {
        gw.post_json(&format!("/openai/v1/{path}"), &json!({}))
            .await?;
        assert_not_charged(&gw, path).await?;
    }
    Ok(())
}

async fn assert_not_charged(gw: &Gateway, path: &str) -> TestResult {
    let turn = gw.turn().await?;
    assert_eq!(turn.cost_basis, Some(CostBasis::NotApplicable), "{path}");
    assert_eq!(turn.cost_usd(), None, "{path}");
    assert_eq!(turn.usage.output_tokens, 0, "{path}");
    Ok(())
}

#[tokio::test]
async fn a_restricted_key_must_name_the_model_it_runs() -> TestResult {
    let gw = Gateway::start_for_models(stored_response(), &["gpt-6-luna"]).await?;
    let json = "application/json";
    for (path, content_type, body) in [
        ("/openai/v1/responses", json, r#"{"prompt":{"id":"p_1"}}"#),
        ("/openai/v1/responses", json, r#"{"model":"other",}"#),
        ("/openai/v1/responses", json, r#"{"model":["other"]}"#),
        ("/openai/v1/responses", "text/plain", "model=other"),
        ("/openai/v1/responses/compact", json, "{}"),
        ("/openai/v1/batches", json, r#"{"input_file_id":"f_1"}"#),
        ("/openai/v1/responses%3Fx=/r_1/cancel", json, "{}"),
        ("/openai/v1/files/%2E%2E/responses", json, "{}"),
        ("/openai/v1/files/%252E%252E/responses", json, "{}"),
        (
            "/google/v1beta/models/other:generateContent",
            json,
            r#"{"model":"gpt-6-luna"}"#,
        ),
        (
            "/google/v1beta/models/gpt-6-luna/%2E%2E/other:generateContent",
            json,
            "{}",
        ),
    ] {
        let resp = gw
            .post(path, content_type, body.as_bytes().to_vec())
            .await?;
        assert_eq!(resp.status(), StatusCode::FORBIDDEN, "{path} {body}");
    }
    let reasons = gw.rejection_reasons().await;
    assert_eq!(reasons.len(), 11);
    assert!(reasons.iter().all(|reason| *reason == "model_denied"));
    Ok(())
}

#[tokio::test]
async fn a_restricted_key_keeps_the_endpoints_that_run_no_model() -> TestResult {
    let gw = Gateway::start_for_models(stored_response(), &["gpt-6-luna"]).await?;
    for path in [
        "/openai/v1/models",
        "/openai/v1/responses/r_1",
        "/openai/v1/files",
        "/openai/v1/batches",
        "/anthropic/v1/models",
        "/google/v1beta/models",
    ] {
        assert!(gw.get(path).await?.contains("r_1"), "{path}");
    }
    for path in [
        "/openai/v1/files",
        "/openai/v1/uploads/u_1/parts",
        "/openai/v1/batches/b_1/cancel",
        "/openai/v1/responses/r_1/cancel",
        "/openai/v1/responses/input_tokens",
        "/groq/openai/v1/files",
        "/google/upload/v1beta/files",
        "/anthropic/v1/messages/count_tokens",
        "/google/v1beta/models/gpt-6-luna:countTokens",
        "/google/v1beta/models/gpt-6-luna:generateContent",
    ] {
        assert!(
            gw.post_json(path, &json!({})).await?.contains("r_1"),
            "{path}"
        );
    }
    assert!(gw.rejection_reasons().await.is_empty());
    Ok(())
}

/// The recorded basis of a realtime session in which the upstream sends `event`.
async fn realtime_basis(
    event: &'static str,
) -> Result<Option<CostBasis>, Box<dyn std::error::Error>> {
    let app = Router::new().route(
        "/v1/realtime",
        get(move |ws: WebSocketUpgrade| async move {
            ws.on_upgrade(move |mut socket| async move {
                let _ = socket.send(AxumWsMessage::Text(event.into())).await;
            })
        }),
    );
    let gw = Gateway::start(app).await?;
    gw.realtime_first_text("?model=gpt-realtime-2.1").await?;
    Ok(gw.turn().await?.cost_basis)
}

#[tokio::test]
async fn an_idle_realtime_session_expects_no_price() -> TestResult {
    assert_eq!(
        realtime_basis(r#"{"type":"session.created"}"#).await?,
        Some(CostBasis::NotApplicable)
    );
    assert_eq!(
        realtime_basis(r#"{"type":"response.done","response":{"status":"completed"}}"#).await?,
        Some(CostBasis::Unknown),
        "a finished response without usage is a gap"
    );
    Ok(())
}
