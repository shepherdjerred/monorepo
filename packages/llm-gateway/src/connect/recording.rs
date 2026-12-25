//! Records what intercepted traffic did, after the client has its answer.
//!
//! Turns are parsed one at a time. Those that wait hold only their captured text, which has a
//! budget of its own, so the memory for recording does not grow with the number of clients.
//! One parsed turn may wait for the archive, and the turns after it are charged meanwhile.

use super::ConnectProxyState;
use super::capture::{self, CaptureBudget, Captured};
use super::ws_turn::WsTurn;
use crate::attribution::{ProxyCallerIdentity, apply_proxy_caller_identity};
use crate::body_scan::accounting_body;
use crate::parsers::{ParsedExchange, WsDirection, WsExchange, WsFrame, parse_ws_exchange};
use crate::types::body_cut::BodyCut;
use chrono::{DateTime, Utc};
use std::collections::HashMap;
use std::sync::Arc;
use tokio::sync::Semaphore;

pub(super) struct Recording {
    pub(super) captured: CaptureBudget,
    parses: Semaphore,
    archive_waits: Semaphore,
}

impl Default for Recording {
    fn default() -> Self {
        Self {
            captured: CaptureBudget::default(),
            parses: Semaphore::new(1),
            archive_waits: Semaphore::new(1),
        }
    }
}

/// The request that `response` answered, after counting what was left out of either.
pub(super) fn finish_request(
    state: &ConnectProxyState,
    request: &capture::Shared,
    response: &Captured,
) -> Captured {
    let request = capture::finish(request);
    for reason in [request.cut, response.cut].into_iter().flatten() {
        state.telemetry.record_body_cut(reason);
    }
    request
}

/// Parse an exchange when its turn comes, and record what it held.
pub(super) async fn record<F>(state: &ConnectProxyState, caller: &ProxyCallerIdentity, parse: F)
where
    F: FnOnce() -> ParsedExchange + Send + 'static,
{
    let Ok(parsing) = state.recording.parses.acquire().await else {
        return;
    };
    // Parsing a long body takes long enough to hold up the streams that share this thread.
    let mut parsed = match tokio::task::spawn_blocking(parse).await {
        Ok(parsed) => parsed,
        Err(err) => {
            tracing::error!(error = %err, "failed to parse an intercepted exchange");
            return;
        }
    };
    if let Some(mut turn) = parsed.turn.take() {
        apply_proxy_caller_identity(&mut turn, caller);
        turn.price_subscription(state.catalog.as_deref());
        let charge = state.store.record_spend(turn.spend_event(&turn.model));
        let archive = async {
            if let Ok(_waiting) = state.recording.archive_waits.try_acquire() {
                drop(parsing);
                state.telemetry.record_turn(turn).await;
            } else {
                // Another turn waits already. If this one did too, those after it would be
                // charged late, and lost if the process ends first.
                state.telemetry.record_turn_now(turn).await;
                drop(parsing);
            }
        };
        let (charged, ()) = tokio::join!(charge, archive);
        if let Err(err) = charged {
            tracing::warn!(error = %err, "failed to record proxy spend event");
        }
    } else {
        drop(parsing);
    }
    if let Some(response) = parsed.agy_quota_response {
        state.telemetry.record_agy_quota_response(response);
    }
    for snapshot in parsed.quotas {
        state.telemetry.record_quota(snapshot.clone()).await;
        if let Err(err) = state.store.upsert_quota_snapshot(snapshot).await {
            tracing::warn!(error = %err, "failed to persist proxy quota snapshot");
        }
    }
}

/// The connection that a WebSocket turn ran on.
pub(super) struct WsSession {
    pub(super) state: Arc<ConnectProxyState>,
    pub(super) caller: ProxyCallerIdentity,
    pub(super) host: String,
    pub(super) path: String,
    pub(super) handshake_headers: HashMap<String, String>,
}

/// Record the turn that the server frame `signal` ended, without holding up the relay.
pub(super) fn record_ws_turn(
    session: &Arc<WsSession>,
    turn: &WsTurn,
    signal: &str,
    received_at: DateTime<Utc>,
) {
    let frames = turn.frames(signal, received_at);
    let held = session
        .state
        .recording
        .captured
        .hold(frames.iter().map(|frame| frame.text.len()).sum());
    if held.is_none() {
        let telemetry = &session.state.telemetry;
        telemetry.record_body_cut(BodyCut::CaptureFull);
    }
    let frames: Vec<(WsDirection, String, DateTime<Utc>)> = frames
        .into_iter()
        .map(|frame| {
            let text = if held.is_some() {
                frame.text.to_owned()
            } else {
                let fields = accounting_body("application/json", frame.text.as_bytes());
                String::from_utf8(fields).unwrap_or_default()
            };
            (frame.direction, text, frame.timestamp)
        })
        .collect();
    let (started_at, ended_at, ttft_ms) = (turn.started_at(), Utc::now(), turn.ttft_ms());
    let session = Arc::clone(session);
    let lifecycle = session.state.lifecycle.clone();
    lifecycle.spawn(async move {
        let parsing = Arc::clone(&session);
        let parse = move || {
            let _held = held;
            let frames: Vec<_> = frames
                .iter()
                .map(|(direction, text, timestamp)| WsFrame {
                    direction: *direction,
                    text,
                    timestamp: *timestamp,
                })
                .collect();
            let mut parsed = parse_ws_exchange(&WsExchange {
                host: &parsing.host,
                path: &parsing.path,
                handshake_headers: &parsing.handshake_headers,
                frames: &frames,
                caller_host: &parsing.caller.host,
                started_at,
                ended_at,
            });
            if let Some(captured) = &mut parsed.turn {
                captured.ttft_ms = ttft_ms;
            }
            parsed
        };
        record(&session.state, &session.caller, parse).await;
    });
}

#[cfg(test)]
mod tests;
