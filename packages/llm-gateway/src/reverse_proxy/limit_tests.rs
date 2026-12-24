//! Budgets and rate limits as a caller meets them over HTTP and Realtime.

use super::test_support::Gateway;
use super::*;
use axum::extract::ws::{Message as AxumWsMessage, WebSocketUpgrade};
use axum::routing::{get, post};

type TestResult = Result<(), Box<dyn std::error::Error>>;

const MODEL: &str = "gpt-6-luna";

async fn ask(gw: &Gateway, path: &str) -> Result<reqwest::Response, Box<dyn std::error::Error>> {
    let body = serde_json::to_vec(&json!({"model": MODEL}))?;
    gw.post(path, "application/json", body).await
}

#[tokio::test]
async fn a_soft_limit_warns_the_caller_and_a_hard_limit_refuses() -> TestResult {
    let gw = Gateway::start(Router::new().fallback(|| async { axum::Json(json!({})) })).await?;
    let fine = ask(&gw, "/openai/v1/responses").await?;
    assert!(fine.headers().get(BUDGET_WARNING_HEADER).is_none());

    gw.set_shared_budget(None, 0.0, 10.0).await?;
    gw.set_shared_budget(Some(Provider::Openai), 0.0, 10.0)
        .await?;
    let warned = ask(&gw, "/openai/v1/responses").await?;
    assert_eq!(warned.status(), StatusCode::OK);
    let warning = warned
        .headers()
        .get(BUDGET_WARNING_HEADER)
        .ok_or("no budget warning")?
        .to_str()?;
    assert!(warning.contains("global:daily"), "{warning}");
    assert!(warning.contains("provider:daily"), "{warning}");

    gw.set_shared_budget(None, 0.0, 0.0).await?;
    let refused = ask(&gw, "/openai/v1/responses").await?;
    assert_eq!(refused.status(), StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(gw.rejection_reasons().await, ["budget_global"]);
    Ok(())
}

#[tokio::test]
async fn a_token_limit_counts_what_requests_used() -> TestResult {
    let app = Router::new()
        .route(
            "/v1/responses",
            post(|| async {
                axum::Json(json!({
                    "model": MODEL,
                    "usage": {"input_tokens": 600, "output_tokens": 500, "total_tokens": 1100}
                }))
            }),
        )
        .fallback(|| async { StatusCode::BAD_REQUEST });
    let gw = Gateway::start(app).await?;
    gw.set_tokens_per_minute(1_000).await;
    // A failed request gives its estimate back.
    for _ in 0..3 {
        let body = json!({"model": MODEL, "input": "x".repeat(3_000)});
        gw.post_json("/openai/v1/chat/completions", &body).await?;
        gw.turn().await?;
    }
    assert_eq!(gw.rejection_reasons().await, Vec::<&str>::new());
    assert_eq!(
        ask(&gw, "/openai/v1/responses").await?.status(),
        StatusCode::OK
    );
    gw.turn().await?;
    assert_eq!(
        ask(&gw, "/openai/v1/responses").await?.status(),
        StatusCode::TOO_MANY_REQUESTS
    );
    assert_eq!(gw.rejection_reasons().await, ["tpm_limit"]);
    Ok(())
}

#[tokio::test]
async fn realtime_tokens_count_against_the_key() -> TestResult {
    const DONE: &str = r#"{"type":"response.done","response":{"status":"completed",
        "usage":{"input_tokens":600,"output_tokens":500,"total_tokens":1100}}}"#;
    let app = Router::new().route(
        "/v1/realtime",
        get(|ws: WebSocketUpgrade| async {
            ws.on_upgrade(|mut socket| async move {
                let _ = socket.send(AxumWsMessage::Text(DONE.into())).await;
            })
        }),
    );
    let gw = Gateway::start(app).await?;
    gw.set_tokens_per_minute(1_000).await;
    gw.realtime_first_text("?model=gpt-realtime-2.1").await?;
    gw.turn().await?;
    let refused = ask(&gw, "/openai/v1/responses").await?;
    assert_eq!(refused.status(), StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(gw.rejection_reasons().await, ["tpm_limit"]);
    Ok(())
}
