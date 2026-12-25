//! What requests with many small JSON values may take, with and without their caller.

use super::super::test_support::Gateway;
use super::super::*;
use axum::Json;
use axum::routing::post;
use futures_util::StreamExt;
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

/// Claude answers with a long text, and the caller leaves before or while it arrives.
#[tokio::test]
async fn little_is_archived_of_a_long_answer_whose_caller_left() -> TestResult {
    const HALF: usize = 512 * 1024;
    for leaves_after_headers in [false, true] {
        let left = Arc::new(tokio::sync::Notify::new());
        let gone = left.clone();
        let (asked, mut was_asked) = tokio::sync::mpsc::unbounded_channel();
        let answer = post(move || async move {
            let half = "x".repeat(HALF);
            let first = format!(r#"{{"id":"m1","content":[{{"type":"text","text":"{half}"#);
            let rest = format!(
                r#"{half}"}}],"stop_reason":"end_turn","usage":{{"input_tokens":1000,"output_tokens":100}}}}"#
            );
            let _ = asked.send(());
            if !leaves_after_headers {
                gone.notified().await;
            }
            let rest = async move {
                if leaves_after_headers {
                    gone.notified().await;
                }
                Ok::<_, std::io::Error>(rest)
            };
            let first = futures_util::stream::iter([Ok(first)]);
            let parts = first.chain(futures_util::stream::once(rest));
            (
                [("content-type", "application/json")],
                Body::from_stream(parts),
            )
        });
        let gw = Gateway::start(Router::new().route("/v1/messages", answer)).await?;
        gw.alias_to("fast", Provider::Anthropic, "claude-opus-5")
            .await?;
        let body = json!({"model": "fast", "messages": [{"role": "user", "content": "hi"}]});
        tokio::select! {
            _ = gw.post(PATH, "application/json", serde_json::to_vec(&body)?) => {
                return Err("the caller got an answer".into());
            }
            () = async {
                was_asked.recv().await;
                // The first half arrives.
                tokio::time::sleep(Duration::from_millis(200)).await;
            } => {}
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
        left.notify_one();
        let turn = gw.turn().await?;
        assert_eq!(
            turn.response_body,
            json!({"truncated": true, "raw_bytes": 64 * 1024})
        );
        assert_eq!(turn.usage.output_tokens, 100);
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
