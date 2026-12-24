use super::observer::{ResponseFacts, ResponseObserver};
use super::*;
use crate::attribution::{NewSpendEvent, build_spend_event};
use crate::auth::generate_virtual_key;
use crate::config::{UpstreamKeys, UpstreamUrls};
use crate::db::MemoryStore;
use crate::types::{
    BudgetPeriod, CreateVirtualKeyInput, KillSwitchScope, ModelAlias, QuotaSnapshot,
    RejectionReason,
};
use async_trait::async_trait;
use axum::body::Bytes;
use axum::routing::post;
use futures_util::{SinkExt, StreamExt};
use std::path::PathBuf;
use tokio::net::TcpListener;
use tokio::sync::Mutex;
use tokio_tungstenite::tungstenite::Message as TungsteniteMessage;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;

#[derive(Default)]
pub(super) struct RecordingTelemetry {
    pub(super) turns: Mutex<Vec<CapturedTurn>>,
    pub(super) rejections: Mutex<Vec<(String, Provider, RejectionReason)>>,
}

#[async_trait]
impl TelemetrySink for RecordingTelemetry {
    async fn record_turn(&self, turn: CapturedTurn) {
        self.turns.lock().await.push(turn);
    }

    async fn record_quota(&self, _snapshot: QuotaSnapshot) {}

    async fn record_budget_rejected(
        &self,
        caller: &str,
        provider: Provider,
        reason: RejectionReason,
    ) {
        self.rejections
            .lock()
            .await
            .push((caller.to_owned(), provider, reason));
    }
}

pub(super) fn load_test_catalog() -> Result<ModelCatalog, GatewayError> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../llm-models/src/catalog.json");
    ModelCatalog::from_file(&path)
}

pub(super) fn test_config(openai_url: String) -> GatewayConfig {
    let mut cfg = GatewayConfig::test_default("admin-secret", "llm-gateway-test");
    cfg.upstream_urls = UpstreamUrls {
        openai: openai_url,
        ..UpstreamUrls::default()
    };
    cfg.upstream_keys = UpstreamKeys {
        openai: Some("sk-real-upstream-openai".to_owned()),
        anthropic: Some("sk-ant-real".to_owned()),
        google: Some("goog-real".to_owned()),
        groq: Some("gsk-real".to_owned()),
    };
    cfg
}

#[tokio::test]
async fn sse_passthrough_rewrites_alias_and_captures_usage_and_cost()
-> Result<(), Box<dyn std::error::Error>> {
    let captured_upstream_req = Arc::new(Mutex::new(None::<(String, Value)>));
    let captured_clone = captured_upstream_req.clone();

    let upstream_app = Router::new().route(
        "/v1/chat/completions",
        post(move |headers: HeaderMap, body: Bytes| {
            let captured = captured_clone.clone();
            async move {
                let auth_hdr = headers
                    .get("authorization")
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or_default()
                    .to_owned();
                let parsed: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
                *captured.lock().await = Some((auth_hdr, parsed));

                let sse_chunks = vec![
                    Ok::<Bytes, std::io::Error>(Bytes::from(
                        "data: {\"id\":\"1\",\"model\":\"gpt-6-luna\",\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}\n\n",
                    )),
                    Ok(Bytes::from(
                        "data: {\"id\":\"1\",\"model\":\"gpt-6-luna\",\"usage\":{\"prompt_tokens\":1000,\"prompt_tokens_details\":{\"cached_tokens\":200},\"completion_tokens\":500,\"total_tokens\":1500}}\n\n",
                    )),
                    Ok(Bytes::from("data: [DONE]\n\n")),
                ];
                let stream = futures_util::stream::iter(sse_chunks);
                let mut resp = Response::new(Body::from_stream(stream));
                resp.headers_mut().insert(
                    HeaderName::from_static("content-type"),
                    HeaderValue::from_static("text/event-stream"),
                );
                resp
            }
        }),
    );

    let upstream_listener = TcpListener::bind("127.0.0.1:0").await?;
    let upstream_addr = upstream_listener.local_addr()?;
    tokio::spawn(async move {
        let _ = axum::serve(upstream_listener, upstream_app).await;
    });

    let store = Arc::new(MemoryStore::new());
    let (plaintext, prefix, digest) = generate_virtual_key();
    store
        .create_virtual_key(
            CreateVirtualKeyInput {
                name: "proxy-tester".to_owned(),
                workload: "ci".to_owned(),
                owner: "jerred".to_owned(),
                allowed_providers: vec!["openai".to_owned()],
                allowed_models: vec!["gpt-6-luna".to_owned()],
                rpm_limit: None,
                tpm_limit: None,
            },
            prefix,
            digest,
        )
        .await?;

    store
        .upsert_alias(ModelAlias {
            alias: "luna-alias".to_owned(),
            target_provider: Provider::Openai.into(),
            target_model: "gpt-6-luna".to_owned(),
            fallback_provider: None,
            fallback_model: None,
            enabled: true,
            updated_at: Utc::now(),
        })
        .await?;

    let telemetry = Arc::new(RecordingTelemetry::default());
    let policy = Arc::new(PolicyEngine::new(store.clone()));
    let catalog = Arc::new(load_test_catalog()?);
    let config = Arc::new(test_config(format!("http://{upstream_addr}")));
    let state = Arc::new(ReverseProxyState::new(
        config,
        store.clone(),
        policy,
        catalog,
        telemetry.clone(),
    )?);

    let gw_listener = TcpListener::bind("127.0.0.1:0").await?;
    let gw_addr = gw_listener.local_addr()?;
    let gw_app = router(state);
    tokio::spawn(async move {
        let _ = axum::serve(gw_listener, gw_app).await;
    });

    let client = reqwest::Client::new();
    let resp = client
        .post(format!("http://{gw_addr}/openai/v1/chat/completions"))
        .header("authorization", format!("Bearer {plaintext}"))
        .header("x-llm-host", "karpathy")
        .json(&json!({
            "model": "luna-alias",
            "stream": true,
            "messages": [{"role": "user", "content": "hello"}]
        }))
        .send()
        .await?;

    assert_eq!(resp.status(), StatusCode::OK);
    let body_text = resp.text().await?;
    assert!(body_text.contains("data: [DONE]"));

    // Verify upstream received real API key and rewritten model
    let captured = captured_upstream_req.lock().await.clone();
    let (auth_hdr, upstream_json) = captured.ok_or("upstream did not receive request")?;
    assert_eq!(auth_hdr, "Bearer sk-real-upstream-openai");
    assert_eq!(
        upstream_json.get("model").and_then(Value::as_str),
        Some("gpt-6-luna")
    );

    // Give the spawned finalize task a brief moment to record turn & spend
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;

    let turns = telemetry.turns.lock().await;
    assert_eq!(turns.len(), 1);
    assert_eq!(turns[0].model, "gpt-6-luna");
    assert_eq!(turns[0].usage.input_tokens, 1000);
    assert_eq!(turns[0].usage.cached_input_tokens, 200);
    assert_eq!(turns[0].usage.output_tokens, 500);
    assert_eq!(turns[0].billing_mode, BillingMode::Api);
    let cost = turns[0].catalog_cost_usd.ok_or("expected catalog cost")?;
    assert!((cost - 0.000332).abs() < 1e-12);

    let summary = store
        .summarize_spend(Utc::now() - chrono::Duration::hours(1))
        .await?;
    assert_eq!(summary.len(), 1);
    assert!((summary[0].total_cost_usd - 0.000332).abs() < 1e-12);
    Ok(())
}

#[tokio::test]
async fn rejects_unauth_kill_switch_403_and_budget_429() -> Result<(), Box<dyn std::error::Error>> {
    let store = Arc::new(MemoryStore::new());
    let (plaintext, prefix, digest) = generate_virtual_key();
    let key = store
        .create_virtual_key(
            CreateVirtualKeyInput {
                name: "budget-tester".to_owned(),
                workload: "ci".to_owned(),
                owner: "jerred".to_owned(),
                allowed_providers: vec!["openai".to_owned()],
                allowed_models: vec!["gpt-5".to_owned()],
                rpm_limit: None,
                tpm_limit: None,
            },
            prefix,
            digest,
        )
        .await?;

    let telemetry = Arc::new(RecordingTelemetry::default());
    let policy = Arc::new(PolicyEngine::new(store.clone()));
    let catalog = Arc::new(load_test_catalog()?);
    let config = Arc::new(test_config("http://127.0.0.1:9".to_owned()));
    let state = Arc::new(ReverseProxyState::new(
        config,
        store.clone(),
        policy,
        catalog,
        telemetry.clone(),
    )?);

    let gw_listener = TcpListener::bind("127.0.0.1:0").await?;
    let gw_addr = gw_listener.local_addr()?;
    let gw_app = router(state);
    tokio::spawn(async move {
        let _ = axum::serve(gw_listener, gw_app).await;
    });

    let client = reqwest::Client::new();
    let url = format!("http://{gw_addr}/openai/v1/chat/completions");

    // 1. Missing/bad key -> 401
    let unauth = client
        .post(&url)
        .header("authorization", "Bearer gw_invalid_0000")
        .json(&json!({"model": "gpt-5"}))
        .send()
        .await?;
    assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

    // 2. Kill switch -> 403
    store
        .upsert_kill_switch(
            KillSwitchScope::Provider,
            "openai".to_owned(),
            "maintenance".to_owned(),
            true,
        )
        .await?;
    let killed = client
        .post(&url)
        .header("authorization", format!("Bearer {plaintext}"))
        .json(&json!({"model": "gpt-5"}))
        .send()
        .await?;
    assert_eq!(killed.status(), StatusCode::FORBIDDEN);

    // Disable kill switch, exceed budget -> 429
    store
        .upsert_kill_switch(
            KillSwitchScope::Provider,
            "openai".to_owned(),
            "clear".to_owned(),
            false,
        )
        .await?;
    store
        .upsert_budget(key.id, BudgetPeriod::Daily, None, 1.0)
        .await?;
    store
        .record_spend(build_spend_event(NewSpendEvent {
            caller: &CallerContext {
                virtual_key_id: Some(key.id),
                caller: key.name.clone(),
                host: "local".to_owned(),
                ..Default::default()
            },
            trace_id: None,
            billing_mode: BillingMode::Api,
            provider: Provider::Openai,
            model: "gpt-5".to_owned(),
            usage: NormalizedUsage::default(),
            cost_usd: 1.5,
            cost_basis: None,
            status_code: 200,
            duration_ms: 10,
            created_at: Utc::now(),
        }))
        .await?;

    let over_budget = client
        .post(&url)
        .header("authorization", format!("Bearer {plaintext}"))
        .json(&json!({"model": "gpt-5"}))
        .send()
        .await?;
    assert_eq!(over_budget.status(), StatusCode::TOO_MANY_REQUESTS);
    let reasons: Vec<_> = telemetry
        .rejections
        .lock()
        .await
        .iter()
        .map(|(_, _, reason)| *reason)
        .collect();
    assert_eq!(
        reasons,
        [RejectionReason::KillSwitch, RejectionReason::BudgetDaily]
    );

    Ok(())
}

fn facts(content_type: &str, body: &[u8]) -> ResponseFacts {
    let operation = Operation::ChatCompletions;
    let mut observer = ResponseObserver::new(Some(content_type), None, operation, Instant::now());
    observer.observe(body);
    observer.finish()
}

#[test]
fn extracts_anthropic_and_google_usage_metadata() {
    let gemini_bytes = br#"{"modelVersion":"gemini-2.5-flash","usageMetadata":{"promptTokenCount":120,"candidatesTokenCount":45,"thoughtsTokenCount":15,"cachedContentTokenCount":30,"totalTokenCount":180}}"#;
    let ResponseFacts { usage, model, .. } = facts("application/json", gemini_bytes);
    assert_eq!(model.as_deref(), Some("gemini-2.5-flash"));
    assert_eq!(usage.input_tokens, 120);
    assert_eq!(usage.output_tokens, 60, "thinking tokens bill as output");
    assert_eq!(usage.reasoning_tokens, 15);
    assert_eq!(usage.cached_input_tokens, 30);
    assert_eq!(usage.total_tokens, 180);

    let anthropic_sse = b"event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"model\":\"claude-sonnet-4-5\",\"usage\":{\"input_tokens\":40,\"cache_read_input_tokens\":500,\"cache_creation_input_tokens\":100,\"output_tokens\":1}}}\n\nevent: message_delta\ndata: {\"type\":\"message_delta\",\"usage\":{\"output_tokens\":85}}\n\n";
    let ResponseFacts {
        usage: a_usage,
        model: a_model,
        ..
    } = facts("text/event-stream", anthropic_sse);
    assert_eq!(a_model.as_deref(), Some("claude-sonnet-4-5"));
    assert_eq!(a_usage.input_tokens, 40);
    assert_eq!(a_usage.cache_read_tokens, 500);
    assert_eq!(a_usage.cache_write_tokens, 100);
    assert_eq!(a_usage.output_tokens, 85);
}

#[tokio::test]
async fn realtime_ws_bridge_proxies_frames_and_captures_usage()
-> Result<(), Box<dyn std::error::Error>> {
    let upstream_listener = TcpListener::bind("127.0.0.1:0").await?;
    let upstream_addr = upstream_listener.local_addr()?;

    tokio::spawn(async move {
        if let Ok((stream, _)) = upstream_listener.accept().await
            && let Ok(mut ws) = tokio_tungstenite::accept_async(stream).await
            && let Some(Ok(msg)) = ws.next().await
        {
            let _ = ws.send(msg).await;
            let done_event = json!({
                "type": "response.done",
                "response": {
                    "model": "gpt-6-luna",
                    "usage": {
                        "input_tokens": 100,
                        "output_tokens": 50,
                        "total_tokens": 150
                    }
                }
            });
            let _ = ws
                .send(TungsteniteMessage::Text(done_event.to_string().into()))
                .await;
            let _ = ws.close(None).await;
        }
    });

    let store = Arc::new(MemoryStore::new());
    let (plaintext, prefix, digest) = generate_virtual_key();
    store
        .create_virtual_key(
            CreateVirtualKeyInput {
                name: "ws-tester".to_owned(),
                workload: "voice".to_owned(),
                owner: "jerred".to_owned(),
                allowed_providers: vec!["openai".to_owned()],
                allowed_models: vec![],
                rpm_limit: None,
                tpm_limit: None,
            },
            prefix,
            digest,
        )
        .await?;

    let telemetry = Arc::new(RecordingTelemetry::default());
    let policy = Arc::new(PolicyEngine::new(store.clone()));
    let catalog = Arc::new(load_test_catalog()?);
    let config = Arc::new(test_config(format!("http://{upstream_addr}")));
    let state = Arc::new(ReverseProxyState::new(
        config,
        store,
        policy,
        catalog,
        telemetry.clone(),
    )?);

    let gw_listener = TcpListener::bind("127.0.0.1:0").await?;
    let gw_addr = gw_listener.local_addr()?;
    let gw_app = router(state);
    tokio::spawn(async move {
        let _ = axum::serve(gw_listener, gw_app).await;
    });

    let mut req =
        format!("ws://{gw_addr}/openai/v1/realtime?model=gpt-6-luna").into_client_request()?;
    req.headers_mut().insert(
        "authorization",
        HeaderValue::from_str(&format!("Bearer {plaintext}"))?,
    );

    let (mut client_ws, _) = tokio_tungstenite::connect_async(req).await?;
    client_ws
        .send(TungsteniteMessage::Text("{\"type\":\"ping\"}".into()))
        .await?;

    let first = client_ws.next().await.ok_or("missing echoed ws frame")??;
    assert_eq!(first.into_text()?.as_str(), "{\"type\":\"ping\"}");

    let second = client_ws
        .next()
        .await
        .ok_or("missing response.done ws frame")??;
    assert!(second.into_text()?.contains("response.done"));

    let _ = client_ws.close(None).await;
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;

    let turns = telemetry.turns.lock().await;
    assert_eq!(turns.len(), 1);
    assert_eq!(turns[0].operation, "realtime");
    assert_eq!(turns[0].usage.input_tokens, 100);
    assert_eq!(turns[0].usage.output_tokens, 50);
    Ok(())
}

#[test]
fn normalizes_accept_encoding_and_strips_x_llm_caller() {
    let mut incoming = HeaderMap::new();
    for (name, val) in [
        ("accept-encoding", "gzip, deflate, br, zstd"),
        ("x-llm-caller", "storm-brain"),
        ("x-llm-launch-id", "launch-1"),
        ("x-hc-terminal", "t16w"),
        ("x-agent-key", "antigravity:a1"),
    ] {
        incoming.insert(HeaderName::from_static(name), HeaderValue::from_static(val));
    }
    let out = build_upstream_headers(&incoming, Provider::Openai, "sk-test");
    assert_eq!(
        out.get("accept-encoding").and_then(|v| v.to_str().ok()),
        Some("gzip")
    );
    for stripped in [
        "x-llm-caller",
        "x-llm-launch-id",
        "x-hc-terminal",
        "x-agent-key",
    ] {
        assert!(out.get(stripped).is_none());
    }

    let mut br_only = HeaderMap::new();
    br_only.insert(
        HeaderName::from_static("accept-encoding"),
        HeaderValue::from_static("br, zstd"),
    );
    assert!(
        build_upstream_headers(&br_only, Provider::Openai, "sk-test")
            .get("accept-encoding")
            .is_none()
    );
}
