//! What is on record for subscription turns while the archive is behind.

use super::super::*;
use super::record;
use crate::archive::{ArchiveClient, ArchiveConfig};
use crate::attribution::ProxyCallerIdentity;
use crate::db::MemoryStore;
use crate::metrics::TelemetryPipeline;
use crate::otel::OtlpTraceExporter;
use crate::parsers::{HttpExchange, ParsedExchange, parse_http_exchange};
use crate::tls::INTERCEPTED_HOSTS;
use crate::types::CapturedTurn;
use chrono::Utc;
use futures_util::future::join_all;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

type TestResult<T = ()> = Result<T, Box<dyn std::error::Error>>;

/// Shorter than one turn may wait for the archive.
const AT_ONCE: Duration = Duration::from_secs(1);
const TURNS: usize = 8;

/// An archive that answers no upload until the sender says so, and then fails the first one.
async fn stuck_archive() -> TestResult<(ArchiveConfig, watch::Sender<bool>)> {
    let (open, opened) = watch::channel(false);
    let first = Arc::new(AtomicBool::new(true));
    let answer = move || {
        let (mut opened, first) = (opened.clone(), Arc::clone(&first));
        async move {
            let gone = opened.wait_for(|open| *open).await.is_err();
            if gone || first.swap(false, Ordering::Relaxed) {
                axum::http::StatusCode::INTERNAL_SERVER_ERROR
            } else {
                axum::http::StatusCode::OK
            }
        }
    };
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let config = ArchiveConfig {
        endpoint: Some(format!("http://{}", listener.local_addr()?)),
        bucket: "llm-archive".to_owned(),
        access_key: Some("test".to_owned()),
        secret_key: Some("test".to_owned()),
        region: "us-east-1".to_owned(),
        extra_secrets: Vec::new(),
    };
    let app = axum::Router::new().fallback(answer);
    tokio::spawn(async move { axum::serve(listener, app).await });
    Ok((config, open))
}

fn turn(trace: usize, request: Value) -> TestResult<CapturedTurn> {
    let headers = HashMap::new();
    let now = Utc::now();
    let answer = br#"{"model":"claude-sonnet-4-6","usage":{"input_tokens":7,"output_tokens":3}}"#;
    let parsed = parse_http_exchange(&HttpExchange {
        host: "api.anthropic.com",
        method: "POST",
        path: "/v1/messages",
        status_code: 200,
        request_headers: &headers,
        response_headers: &headers,
        request_body: br#"{"model":"claude-sonnet-4-6","messages":[]}"#,
        response_body: answer,
        caller_host: "macbook",
        started_at: now,
        ended_at: now,
    });
    let mut turn = parsed.turn.ok_or("no turn")?;
    turn.trace_id = format!("{trace:032x}");
    turn.request_body = request;
    Ok(turn)
}

#[tokio::test]
async fn a_turn_is_charged_at_once_while_the_archive_is_behind() -> TestResult {
    let (config, open) = stuck_archive().await?;
    let store = Arc::new(MemoryStore::new());
    let archive = ArchiveClient::new(config)?;
    let otlp = OtlpTraceExporter::new(None, "llm-gateway".to_owned(), Vec::new())?;
    let telemetry = Arc::new(TelemetryPipeline::new(store.clone(), archive, otlp));
    let (_, _, ca) = CertAuthority::generate_ephemeral_ca(&INTERCEPTED_HOSTS)?;
    let state = ConnectProxyState::new(Arc::new(ca), telemetry.clone(), store.clone())?;
    let caller = ProxyCallerIdentity {
        host: "macbook".to_owned(),
        launch_id: None,
        hc_terminal: None,
        agent_key: None,
    };
    let record_turn = |turn| {
        let parsed = ParsedExchange {
            turn: Some(turn),
            ..ParsedExchange::default()
        };
        record(&state, &caller, move || parsed)
    };

    // The first takes all the memory for bodies until its upload is answered.
    record_turn(turn(0, json!(vec![0; 1_000_000]))?).await;
    let turns = (1..=TURNS).map(|trace| turn(trace, json!({"text": "x".repeat(4096)})));
    let others = turns.collect::<TestResult<Vec<_>>>()?;
    let others = join_all(others.into_iter().map(record_turn));
    let charged = async {
        loop {
            let notified = store.spend_notify.notified();
            if store.state.read().await.spend_events.len() > TURNS {
                break;
            }
            notified.await;
        }
        open.send(true)
    };
    let (_, charged) = tokio::join!(others, tokio::time::timeout(AT_ONCE, charged));
    assert!(charged.is_ok(), "a turn waited for the archive");
    telemetry.finish(Duration::from_secs(20)).await;

    let kept = store.state.read().await;
    let mut charged: Vec<_> = kept
        .spend_events
        .iter()
        .filter_map(|event| event.trace_id.clone())
        .collect();
    charged.sort();
    let expected = |traces: std::ops::RangeInclusive<usize>| {
        traces.map(|n| format!("{n:032x}")).collect::<Vec<_>>()
    };
    assert_eq!(charged, expected(0..=TURNS), "each is charged once");
    // The failed upload has no entry. The others have one, even those without their bodies.
    let mut archived: Vec<_> = kept.traces.keys().map(|(trace, _)| trace.clone()).collect();
    archived.sort();
    assert_eq!(archived, expected(1..=TURNS));
    Ok(())
}
