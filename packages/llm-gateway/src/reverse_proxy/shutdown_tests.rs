//! What a gateway that has been told to stop still records.

use super::test_support::Gateway;
use super::*;
use crate::lifecycle::DRAIN_LIMIT;
use crate::types::CostBasis;
use axum::extract::ws::{Message, WebSocketUpgrade};
use axum::routing::{get, post};
use futures_util::{SinkExt, StreamExt};
use tokio::sync::watch;
use tokio_tungstenite::tungstenite::Message as ClientMessage;

type TestResult = Result<(), Box<dyn std::error::Error>>;

const PATH: &str = "/openai/v1/chat/completions";
const CHAT: &str = "/v1/chat/completions";
const SHORT: Duration = Duration::from_millis(100);

fn body() -> Result<Vec<u8>, serde_json::Error> {
    serde_json::to_vec(&json!({"model": "gpt-6-luna", "messages": []}))
}

/// Stop as the process does. The test server itself is not waited for.
async fn stop_within(limit: Duration, gw: &Gateway) {
    let (stop, _) = watch::channel(false);
    let servers = std::future::ready(());
    gw.lifecycle.finish_within(limit, &stop, servers).await;
}

#[tokio::test]
async fn an_abandoned_request_is_on_record_before_the_process_exits() -> TestResult {
    let answer = || async {
        tokio::time::sleep(SHORT * 5).await;
        axum::Json(json!({"id": "c1", "model": "gpt-6-luna", "choices": [],
            "usage": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}}))
    };
    let gw = Gateway::start(Router::new().route(CHAT, post(answer))).await?;
    let request = gw.post(PATH, "application/json", body()?);
    assert!(tokio::time::timeout(SHORT, request).await.is_err());
    stop_within(DRAIN_LIMIT, &gw).await;
    assert_eq!(gw.spend_event_count().await, 1);
    assert_eq!(gw.spend().await?.usage.input_tokens, 10);
    Ok(())
}

#[tokio::test]
async fn requests_that_outlast_the_drain_are_recorded_as_unknown() -> TestResult {
    let silent = || async { std::future::pending::<StatusCode>().await };
    let gw = Gateway::start(Router::new().route(CHAT, post(silent))).await?;
    let stop = async {
        // Let the request arrive first.
        tokio::time::sleep(SHORT).await;
        stop_within(SHORT, &gw).await;
    };
    let (resp, ()) = tokio::join!(gw.post(PATH, "application/json", body()?), stop);
    assert_eq!(resp?.status(), StatusCode::BAD_GATEWAY);
    assert_eq!(gw.spend_event_count().await, 1);
    assert_eq!(gw.spend().await?.cost_basis, Some(CostBasis::Unknown));

    let endless = || async {
        let event = r#"data: {"id":"c1","model":"gpt-6-luna","choices":[]}"#;
        let first = futures_util::stream::iter([Ok::<_, std::io::Error>(format!("{event}\n\n"))]);
        (
            [("content-type", "text/event-stream")],
            Body::from_stream(first.chain(futures_util::stream::pending())),
        )
    };
    let gw = Gateway::start(Router::new().route(CHAT, post(endless))).await?;
    let mut resp = gw.post(PATH, "application/json", body()?).await?;
    assert!(resp.chunk().await?.is_some());
    let (rest, ()) = tokio::join!(resp.chunk(), stop_within(SHORT, &gw));
    assert!(rest.is_err(), "the caller must see it break");
    assert_eq!(gw.spend_event_count().await, 1);
    assert_eq!(gw.spend().await?.cost_basis, Some(CostBasis::Unknown));
    Ok(())
}

/// Answers each message with a response that takes a while.
async fn realtime(ws: WebSocketUpgrade) -> Response {
    ws.on_upgrade(|mut ws| async move {
        while let Some(Ok(Message::Text(_))) = ws.recv().await {
            let created = json!({"type": "response.created", "response": {}});
            let done = json!({"type": "response.done", "response": {"status": "completed",
                "usage": {"input_tokens": 10, "output_tokens": 5, "total_tokens": 15}}});
            let _ = ws.send(Message::Text(created.to_string().into())).await;
            tokio::time::sleep(SHORT * 5).await;
            let _ = ws.send(Message::Text(done.to_string().into())).await;
        }
    })
}

#[tokio::test]
async fn a_realtime_session_ends_after_the_response_in_progress() -> TestResult {
    let app = Router::new().route("/v1/realtime", get(realtime));
    let gw = Gateway::start(app).await?;
    let mut ws = gw.realtime("?model=gpt-realtime-2.1").await?;
    for _ in 0..2 {
        ws.send(ClientMessage::Text("{}".into())).await?;
        for _ in 0..2 {
            ws.next().await.ok_or("no realtime frame")??;
        }
    }
    let first = (gw.turn().await?, gw.turn().await?);
    assert_eq!(first.0.usage.input_tokens, 10);
    assert_eq!(first.0.trace_id, first.1.trace_id);
    assert_ne!(first.0.span_id, first.1.span_id);

    ws.send(ClientMessage::Text("{}".into())).await?;
    ws.next().await.ok_or("no realtime frame")??;
    let rest = async {
        let mut frames = Vec::new();
        while let Some(Ok(frame)) = ws.next().await {
            frames.push(frame);
        }
        frames
    };
    let (frames, ()) = tokio::join!(rest, stop_within(DRAIN_LIMIT, &gw));
    let done = frames.first().ok_or("no last frame")?.to_text()?;
    assert!(done.contains("response.done"));
    assert!(frames.last().is_some_and(ClientMessage::is_close));
    assert_eq!(gw.spend_event_count().await, 3);
    Ok(())
}

#[tokio::test]
async fn a_stopping_gateway_passes_on_no_message_that_starts_a_realtime_response() -> TestResult {
    let (seen_tx, mut seen) = tokio::sync::mpsc::unbounded_channel();
    let provider = move |ws: WebSocketUpgrade| async move {
        ws.on_upgrade(move |mut ws| async move {
            while let Some(Ok(Message::Text(text))) = ws.recv().await {
                let kind = if text.contains("response.cancel") {
                    "response.done"
                } else {
                    "response.created"
                };
                let _ = seen_tx.send(text.to_string());
                let event = json!({"type": kind, "response": {"status": "cancelled"}});
                let _ = ws.send(Message::Text(event.to_string().into())).await;
            }
        })
    };
    let gw = Gateway::start(Router::new().route("/v1/realtime", get(provider))).await?;
    let mut ws = gw.realtime("?model=gpt-realtime-2.1").await?;
    let create = r#"{"type":"response.create"}"#;
    let cancel = r#"{"type":"response.cancel"}"#;
    ws.send(ClientMessage::Text(create.into())).await?;
    ws.next().await.ok_or("no realtime frame")??;

    let rest = async {
        gw.lifecycle.closing().await;
        for text in [create, r#"{"type":"input_audio_buffer.append"}"#, cancel] {
            ws.send(ClientMessage::Text(text.into())).await?;
        }
        while let Some(Ok(_)) = ws.next().await {}
        Ok::<_, Box<dyn std::error::Error>>(())
    };
    let (rest, ()) = tokio::join!(rest, stop_within(DRAIN_LIMIT, &gw));
    rest?;
    assert_eq!(seen.recv().await.as_deref(), Some(create));
    assert_eq!(seen.recv().await.as_deref(), Some(cancel));
    assert_eq!(gw.spend_event_count().await, 1);
    Ok(())
}

#[tokio::test]
async fn a_realtime_response_that_is_cut_off_is_unknown_and_an_idle_session_free() -> TestResult {
    for (asks, basis) in [
        (true, CostBasis::Unknown),
        (false, CostBasis::NotApplicable),
    ] {
        let app = Router::new().route("/v1/realtime", get(realtime));
        let gw = Gateway::start(app).await?;
        let mut ws = gw.realtime("?model=gpt-realtime-2.1").await?;
        if asks {
            ws.send(ClientMessage::Text("{}".into())).await?;
            ws.next().await.ok_or("no realtime frame")??;
        }
        drop(ws);
        let spend = gw.spend().await?;
        assert_eq!(spend.cost_basis, Some(basis));
        assert_eq!(spend.details.estimated_cost_usd.is_some(), asks);
        assert_eq!(gw.spend_event_count().await, 1);
    }
    Ok(())
}
