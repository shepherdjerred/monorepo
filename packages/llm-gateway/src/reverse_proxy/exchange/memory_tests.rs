//! What requests with many small JSON values may take, with and without their caller.

use super::super::test_support::Gateway;
use super::super::*;
use axum::Json;
use axum::routing::post;
use std::sync::atomic::{AtomicUsize, Ordering};

type TestResult = Result<(), Box<dyn std::error::Error>>;

const PATH: &str = "/openai/v1/chat/completions";
const CHAT: &str = "/v1/chat/completions";
/// Long enough to send and parse a request on a busy machine.
const SOON: Duration = Duration::from_secs(5);

/// A request with about `text` bytes of one-field objects, the densest JSON there is.
fn dense(id: &str, text: usize) -> Vec<u8> {
    let objects = r#"{"a":1},"#.repeat(text / 8);
    format!(r#"{{"id":"{id}","model":"gpt-6-luna","messages":[{objects}1]}}"#).into_bytes()
}

#[tokio::test]
async fn abandoned_dense_requests_leave_half_of_the_memory_to_others() -> TestResult {
    /// About 8.5 MiB each once parsed, so three fit in either half.
    const TEXT: usize = 144 * 1024;
    let asked = Arc::new(AtomicUsize::new(0));
    let provider = asked.clone();
    let answer = post(move |body: String| async move {
        provider.fetch_add(1, Ordering::SeqCst);
        if body.starts_with(r#"{"id":"new""#) {
            return Json(json!({"id": "c1", "choices": [], "usage": {"total_tokens": 2}}));
        }
        std::future::pending().await
    });
    let gw = Gateway::start(Router::new().route(CHAT, answer)).await?;

    for sent in 1..=8 {
        let request = gw.post(PATH, "application/json", dense("old", TEXT));
        let was_asked = async {
            while asked.load(Ordering::SeqCst) < sent {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        };
        tokio::select! {
            _ = request => return Err("the caller got an answer".into()),
            () = was_asked => {}
        }
        // The ones without room end, and only then is their memory free again.
        if sent > 3 {
            assert_eq!(gw.turn().await?.status_code, 499);
        }
    }

    let new = || gw.post(PATH, "application/json", dense("new", TEXT));
    let answers = async { tokio::join!(new(), new(), new()) };
    let (first, second, third) = tokio::time::timeout(SOON, answers).await?;
    for answer in [first?, second?, third?] {
        assert_eq!(answer.status(), StatusCode::OK);
    }
    Ok(())
}

#[tokio::test]
async fn a_small_text_that_would_fill_the_memory_is_refused_unread() -> TestResult {
    let gw = Gateway::start(Router::new()).await?;
    let refused = gw
        .post(PATH, "application/json", dense("old", 4 * 1024 * 1024))
        .await?;
    assert_eq!(refused.status(), StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(gw.spend_event_count().await, 0);
    Ok(())
}
