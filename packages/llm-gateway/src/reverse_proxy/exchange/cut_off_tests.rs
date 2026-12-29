//! Requests that end after they were sent and before the caller had an answer.

use super::super::test_support::Gateway;
use super::super::*;
use crate::types::CostBasis;
use axum::Json;
use axum::routing::post;
use futures_util::StreamExt;
use std::sync::atomic::{AtomicUsize, Ordering};
use tokio::io::AsyncReadExt;

type TestResult = Result<(), Box<dyn std::error::Error>>;

const PATH: &str = "/openai/v1/chat/completions";
const CHAT: &str = "/v1/chat/completions";
const CALLER_WAITS: Duration = Duration::from_millis(150);
const PROVIDER_TAKES: Duration = Duration::from_millis(400);
const MIB: usize = 1024 * 1024;

fn body(model: &str) -> Result<Vec<u8>, serde_json::Error> {
    serde_json::to_vec(&json!({"model": model, "messages": [{"role": "user", "content": "hi"}]}))
}

async fn leave_early(gw: &Gateway, body: Vec<u8>) -> TestResult {
    let left = tokio::time::timeout(CALLER_WAITS, gw.post(PATH, "application/json", body)).await;
    assert!(left.is_err(), "the caller must leave before the answer");
    Ok(())
}

#[tokio::test]
async fn an_answer_that_arrives_after_the_caller_left_is_charged() -> TestResult {
    let openai = || async {
        tokio::time::sleep(PROVIDER_TAKES).await;
        Json(json!({"id": "c1", "model": "gpt-6-luna", "choices": [],
                   "usage": {"prompt_tokens": 1000, "completion_tokens": 100,
                             "total_tokens": 1100}}))
    };
    let claude = || async {
        tokio::time::sleep(PROVIDER_TAKES).await;
        Json(
            json!({"id": "m1", "type": "message", "role": "assistant", "model": "claude-opus-5",
                   "content": [{"type": "text", "text": "hi"}], "stop_reason": "end_turn",
                   "usage": {"input_tokens": 1000, "output_tokens": 100}}),
        )
    };
    let app = Router::new()
        .route(CHAT, post(openai))
        .route("/v1/messages", post(claude));
    for provider in [Provider::Openai, Provider::Anthropic] {
        let gw = Gateway::start(app.clone()).await?;
        let model = match provider {
            Provider::Anthropic => "claude-opus-5",
            _ => "gpt-6-luna",
        };
        gw.alias_to("fast", provider, model).await?;
        leave_early(&gw, body("fast")?).await?;
        let spend = gw.spend().await?;
        assert_eq!(spend.model, model);
        assert_eq!(
            (spend.usage.input_tokens, spend.usage.output_tokens),
            (1000, 100)
        );
        assert!(spend.cost_usd > 0.0);
        assert_eq!(gw.spend_event_count().await, 1);
    }
    Ok(())
}

#[tokio::test]
async fn a_connection_that_breaks_after_sending_leaves_an_unpriced_event() -> TestResult {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let address = listener.local_addr()?;
    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            let _ = socket.read(&mut [0; 4096]).await;
        }
    });
    let gw = Gateway::start_with_openai_at(address, Router::new()).await?;
    let resp = gw
        .post(PATH, "application/json", body("gpt-6-luna")?)
        .await?;
    assert_eq!(resp.status(), StatusCode::BAD_GATEWAY);
    let spend = gw.spend().await?;
    assert_eq!(spend.cost_basis, Some(CostBasis::Unknown));
    assert_eq!(spend.model, "gpt-6-luna");
    // Budgets count what it may have cost, and spend does not.
    assert_eq!(spend.cost_usd, 0.0);
    assert!(spend.details.estimated_cost_usd > Some(0.0));
    assert_eq!(gw.turn().await?.status_code, 502);
    Ok(())
}

#[tokio::test]
async fn a_connection_that_was_never_made_leaves_no_event() -> TestResult {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let address = listener.local_addr()?;
    drop(listener);
    let gw = Gateway::start_with_openai_at(address, Router::new()).await?;
    let resp = gw
        .post(PATH, "application/json", body("gpt-6-luna")?)
        .await?;
    assert_eq!(resp.status(), StatusCode::BAD_GATEWAY);
    tokio::time::sleep(CALLER_WAITS).await;
    assert_eq!(gw.spend_event_count().await, 0);
    Ok(())
}

/// Counts the requests that a provider is working on.
#[derive(Clone, Default)]
struct Working(Arc<AtomicUsize>);

struct Work(Arc<AtomicUsize>);

impl Working {
    fn start(&self) -> Work {
        self.0.fetch_add(1, Ordering::SeqCst);
        Work(self.0.clone())
    }

    fn count(&self) -> usize {
        self.0.load(Ordering::SeqCst)
    }

    async fn settles_at(&self, count: usize) -> bool {
        for _ in 0..500 {
            if self.count() == count {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        false
    }
}

impl Drop for Work {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

#[tokio::test]
async fn a_stream_that_starts_after_the_caller_left_is_closed() -> TestResult {
    let working = Working::default();
    let provider = working.clone();
    let stream = move || async move {
        let work = provider.start();
        tokio::time::sleep(PROVIDER_TAKES).await;
        let events = futures_util::stream::unfold(work, |work| async move {
            tokio::time::sleep(Duration::from_millis(20)).await;
            let event = r#"data: {"id":"c1","model":"gpt-6-luna","choices":[]}"#;
            Some((Ok::<_, std::io::Error>(format!("{event}\n\n")), work))
        });
        (
            [("content-type", "text/event-stream")],
            Body::from_stream(events),
        )
    };
    let gw = Gateway::start(Router::new().route(CHAT, post(stream))).await?;
    leave_early(&gw, body("gpt-6-luna")?).await?;
    assert_eq!(gw.spend().await?.cost_basis, Some(CostBasis::Unknown));
    assert!(working.settles_at(0).await, "the provider must be stopped");
    Ok(())
}

#[tokio::test]
async fn an_answer_on_its_way_to_a_caller_who_leaves_is_not_read_on() -> TestResult {
    let answer = || async {
        let parts = futures_util::stream::iter([
            r#"{"id":"c1","model":"gpt-6-luna","choices":[],"#,
            r#""usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}"#,
        ])
        .then(|part| async move {
            tokio::time::sleep(CALLER_WAITS).await;
            Ok::<_, std::io::Error>(part)
        });
        (
            [("content-type", "application/json")],
            Body::from_stream(parts),
        )
    };
    let gw = Gateway::start(Router::new().route(CHAT, post(answer))).await?;
    let mut response = gw
        .post(PATH, "application/json", body("gpt-6-luna")?)
        .await?;
    assert!(response.chunk().await?.is_some());
    drop(response);
    let turn = gw.turn().await?;
    assert_eq!(turn.status_code, 200);
    assert_eq!(turn.cost_basis, Some(CostBasis::Unknown));
    Ok(())
}

#[tokio::test]
async fn no_fallback_is_asked_after_the_caller_left() -> TestResult {
    let asked = Arc::new(AtomicUsize::new(0));
    let fallback = asked.clone();
    let app = Router::new()
        .route(
            CHAT,
            post(|| async {
                tokio::time::sleep(PROVIDER_TAKES).await;
                StatusCode::BAD_GATEWAY
            }),
        )
        .route(
            "/openai/v1/chat/completions",
            post(move || async move {
                fallback.fetch_add(1, Ordering::SeqCst);
                Json(json!({}))
            }),
        );
    let gw = Gateway::start(app).await?;
    let targets = [
        (Provider::Openai, "gpt-6-luna"),
        (Provider::Groq, "openai/gpt-oss-120b"),
    ];
    gw.alias_with_fallbacks("fast", &targets).await?;
    leave_early(&gw, body("fast")?).await?;
    let turn = gw.turn().await?;
    assert_eq!((turn.provider, turn.status_code), (Provider::Openai, 502));
    assert_eq!(asked.load(Ordering::SeqCst), 0);
    Ok(())
}

#[tokio::test]
async fn abandoned_large_requests_stay_within_their_memory_and_let_new_ones_pass() -> TestResult {
    const REQUESTS: usize = 16;
    let working = Working::default();
    let provider = working.clone();
    let app = Router::new()
        .route(
            CHAT,
            post(move |body: Body| async move {
                let _work = provider.start();
                let sent = axum::body::to_bytes(body, 64 * MIB).await;
                if sent.is_ok_and(|sent| sent.windows(4).take(64).any(|at| at == b"\"new")) {
                    return Json(json!({"id": "c1", "choices": [],
                        "usage": {"prompt_tokens": 10, "completion_tokens": 1, "total_tokens": 11}}));
                }
                std::future::pending().await
            }),
        );
    let gw = Gateway::start(app).await?;
    // Text and parsed text take 8 MiB, so three fit in 32 MiB beside their overhead.
    let large = |id: &str| {
        serde_json::to_vec(&json!({"a": id, "model": "gpt-6-luna",
            "messages": [{"role": "user", "content": "x".repeat(4 * MIB)}]}))
    };
    let request = large("old")?;
    let mut callers = Vec::new();
    for _ in 0..REQUESTS {
        callers.push(gw.post(PATH, "application/json", request.clone()));
    }
    let all = futures_util::future::join_all(callers);
    tokio::select! {
        _ = all => return Err("a caller got an answer".into()),
        all_sent = working.settles_at(REQUESTS) => assert!(all_sent),
    }

    assert!(working.settles_at(3).await, "{} go on", working.count());
    for _ in 3..REQUESTS {
        let turn = gw.turn().await?;
        assert_eq!(turn.status_code, 499);
        assert_eq!(turn.cost_basis, Some(CostBasis::Unknown));
    }
    let resp = gw.post(PATH, "application/json", large("new")?).await?;
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(working.count(), 3, "the abandoned ones still go on");
    Ok(())
}
