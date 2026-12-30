//! Budgets and rate limits as a caller meets them over HTTP and Realtime.

use super::rejections::BUDGET_WARNING_HEADER;
use super::test_support::{Gateway, too_many_values};
use super::*;
use axum::extract::ws::{Message as AxumWsMessage, WebSocketUpgrade};
use axum::routing::{get, post};
use tokio::io::AsyncReadExt;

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
    // The order in which budgets were saved does not decide which one is named.
    gw.set_shared_budget(Some(Provider::Openai), 0.0, 0.0)
        .await?;
    gw.set_shared_budget(None, 0.0, 0.0).await?;
    ask(&gw, "/openai/v1/responses").await?;
    assert_eq!(
        gw.rejection_reasons().await,
        ["budget_global", "budget_global"]
    );
    Ok(())
}

/// A provider that sends a stream but never says what it used.
#[tokio::test]
async fn a_hard_limit_counts_what_turns_of_unknown_cost_may_have_cost() -> TestResult {
    let stream = || async {
        let delta = r#"{"model":"gpt-6-luna","choices":[{"delta":{"content":"abcdefgh"}}]}"#;
        let events = format!("data: {delta}\n\n").repeat(100);
        ([("content-type", "text/event-stream")], events)
    };
    let gw = Gateway::start(Router::new().route("/v1/chat/completions", post(stream))).await?;
    let path = "/openai/v1/chat/completions";
    let answered = ask(&gw, path).await?;
    assert_eq!(answered.status(), StatusCode::OK);
    answered.text().await?;
    let spend = gw.spend().await?;
    assert_eq!(spend.cost_usd, 0.0);
    let estimate = spend.details.estimated_cost_usd.ok_or("no estimate")?;
    // 200 tokens arrived, far fewer than are assumed of an answer that nobody saw.
    let of_output = |tokens| {
        let usage = crate::types::NormalizedUsage {
            output_tokens: tokens,
            ..Default::default()
        };
        super::tests::load_test_catalog().map(|c| c.compute_cost_usd(MODEL, &usage, Utc::now()))
    };
    assert!(Some(estimate) > of_output(200)?);
    assert!(Some(estimate) < of_output(300)?);

    gw.set_shared_budget(None, estimate / 2.0, estimate * 2.0)
        .await?;
    let warned = ask(&gw, path).await?;
    assert_eq!(warned.status(), StatusCode::OK);
    assert!(warned.headers().contains_key(BUDGET_WARNING_HEADER));
    gw.set_shared_budget(None, 0.0, estimate).await?;
    let refused = ask(&gw, path).await?;
    assert_eq!(refused.status(), StatusCode::TOO_MANY_REQUESTS);
    Ok(())
}

#[tokio::test]
async fn a_request_that_is_too_large_is_refused_in_the_format_of_its_api() -> TestResult {
    let gw = Gateway::start(Router::new().fallback(|| async { axum::Json(json!({})) })).await?;
    let dense = too_many_values(MODEL);
    let dense_size = format!("{} bytes", dense.len());
    let long = vec![b' '; MAX_REQUEST_BODY_BYTES + 1];
    let long_size = format!("{MAX_REQUEST_BODY_BYTES} bytes");
    for (path, body, size, anthropic) in [
        ("/openai/v1/responses", &dense, &dense_size, false),
        ("/v1/chat/completions", &long, &long_size, false),
        ("/anthropic/v1/messages", &dense, &dense_size, true),
        ("/anthropic/v1/messages", &long, &long_size, true),
    ] {
        let refused = gw.post(path, "application/json", body.clone()).await?;
        assert_eq!(refused.status(), StatusCode::PAYLOAD_TOO_LARGE, "{path}");
        let answer: serde_json::Value = refused.json().await?;
        let error = &answer["error"];
        let message = error["message"].as_str().ok_or("no message")?;
        assert!(message.contains(size.as_str()), "{message}");
        if anthropic {
            assert_eq!(answer["type"], "error");
            assert_eq!(error["type"], "request_too_large");
        } else {
            assert_eq!(error["type"], "invalid_request_error");
            assert_eq!(error["code"], "request_too_large");
        }
    }
    assert_eq!(gw.rejection_reasons().await, ["request_too_large"; 4]);
    assert_eq!(gw.spend_event_count().await, 0);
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
async fn a_request_that_no_provider_received_gives_its_estimate_back() -> TestResult {
    // Nothing listens at this address any more.
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let address = listener.local_addr()?;
    drop(listener);
    let gw = Gateway::start_with(Router::new(), |config| {
        config.upstream_urls.openai = format!("http://{address}");
        config.upstream_keys.google = None;
    })
    .await?;
    gw.set_tokens_per_minute(1_000).await;
    // OpenAI cannot be reached, and the gateway has no key for Google.
    for path in [
        "/openai/v1/responses",
        "/google/v1beta/openai/chat/completions",
    ] {
        for _ in 0..3 {
            let body = json!({"model": MODEL, "input": "x".repeat(3_000)});
            let body = serde_json::to_vec(&body)?;
            let failed = gw.post(path, "application/json", body).await?;
            assert_eq!(failed.status(), StatusCode::BAD_GATEWAY, "{path}");
        }
    }
    assert!(gw.rejection_reasons().await.is_empty());
    Ok(())
}

#[tokio::test]
async fn a_request_that_a_provider_may_have_run_keeps_its_estimate() -> TestResult {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let address = listener.local_addr()?;
    let hang_up = tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            let _ = socket.read(&mut [0; 4096]).await;
        }
    });
    let gw = Gateway::start_with(Router::new(), |config| {
        config.upstream_urls.openai = format!("http://{address}");
    })
    .await?;
    gw.set_tokens_per_minute(1_000).await;
    let body = serde_json::to_vec(&json!({"model": MODEL, "input": "x".repeat(3_000)}))?;
    for status in [StatusCode::BAD_GATEWAY, StatusCode::TOO_MANY_REQUESTS] {
        let answer = gw
            .post("/openai/v1/responses", "application/json", body.clone())
            .await?;
        assert_eq!(answer.status(), status);
    }
    hang_up.abort();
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

#[tokio::test]
async fn free_moderation_proceeds_when_paid_budgets_are_exhausted() -> TestResult {
    let app = Router::new()
        .route(
            "/v1/moderations",
            post(|| async {
                axum::Json(
                    json!({"id": "modr-1", "model": "omni-moderation-latest", "results": []}),
                )
            }),
        )
        .fallback(|| async { axum::Json(json!({})) });
    let gw = Gateway::start(app).await?;
    gw.set_daily_budget(0.0).await?;
    gw.set_shared_budget(Some(Provider::Openai), 0.0, 0.0)
        .await?;

    // Paid chat completions are still hard-blocked.
    let blocked_paid = ask(&gw, "/openai/v1/chat/completions").await?;
    assert_eq!(blocked_paid.status(), StatusCode::TOO_MANY_REQUESTS);

    // Zero-cost moderations (explicit free model, pricing alias, and default moderation path)
    // still succeed with no false budget warning header.
    for body in [
        json!({"model": "omni-moderation-latest", "input": "hello"}),
        json!({"model": "omni-moderation-2024-09-26", "input": "hello"}),
        json!({"input": "hello"}),
    ] {
        let resp = gw
            .post(
                "/openai/v1/moderations",
                "application/json",
                serde_json::to_vec(&body)?,
            )
            .await?;
        assert_eq!(resp.status(), StatusCode::OK, "{body}");
        assert!(resp.headers().get(BUDGET_WARNING_HEADER).is_none());
    }

    // Paid models and traversal paths targeting /moderations stay hard-blocked.
    let paid_on_mod = gw
        .post(
            "/openai/v1/moderations",
            "application/json",
            serde_json::to_vec(&json!({"model": MODEL, "input": "hello"}))?,
        )
        .await?;
    assert_eq!(paid_on_mod.status(), StatusCode::TOO_MANY_REQUESTS);

    let traversal = gw
        .post(
            "/openai/v1/moderations/../chat/completions",
            "application/json",
            serde_json::to_vec(&json!({"input": "hello"}))?,
        )
        .await?;
    assert_eq!(traversal.status(), StatusCode::TOO_MANY_REQUESTS);

    // Kill-switches and rate limits still enforce on free moderation.
    gw.kill_model("omni-moderation-latest").await?;
    let killed = gw
        .post(
            "/openai/v1/moderations",
            "application/json",
            serde_json::to_vec(&json!({"model": "omni-moderation-latest", "input": "hello"}))?,
        )
        .await?;
    assert_eq!(killed.status(), StatusCode::FORBIDDEN);

    gw.set_tokens_per_minute(10).await;
    let rate_limited = gw
        .post(
            "/openai/v1/moderations",
            "application/json",
            serde_json::to_vec(&json!({"input": "x".repeat(500)}))?,
        )
        .await?;
    assert_eq!(rate_limited.status(), StatusCode::TOO_MANY_REQUESTS);
    Ok(())
}
