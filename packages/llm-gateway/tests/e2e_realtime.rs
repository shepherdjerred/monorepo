//! Realtime WebSocket bridge against a mock upstream: `?model=` is required and audio usage from
//! `response.done` lands in `spend_events` at the catalog's audio rates.

use futures_util::{SinkExt, StreamExt};
use llm_gateway::auth::generate_virtual_key;
use llm_gateway::catalog::ModelCatalog;
use llm_gateway::config::{GatewayConfig, UpstreamKeys, UpstreamUrls};
use llm_gateway::db::MemoryStore;
use llm_gateway::metrics::TelemetryPipeline;
use llm_gateway::policy::PolicyEngine;
use llm_gateway::reverse_proxy::{ReverseProxyState, router as reverse_proxy_router};
use llm_gateway::types::{CreateVirtualKeyInput, GatewayStore, TelemetrySink};
use serde_json::json;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::net::TcpListener;
use tokio::time::{Duration, sleep};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;

struct RealtimeGateway {
    addr: std::net::SocketAddr,
    plaintext_key: String,
    store: Arc<MemoryStore>,
}

/// Serve the reverse proxy against `upstream_addr` with one OpenAI-scoped virtual key.
async fn serve_realtime_gateway(
    upstream_addr: std::net::SocketAddr,
) -> Result<RealtimeGateway, Box<dyn std::error::Error>> {
    let store = Arc::new(MemoryStore::new());
    let (plaintext_key, key_prefix, key_hash) = generate_virtual_key();
    store
        .create_virtual_key(
            CreateVirtualKeyInput {
                name: "e2e-streambot-voice".to_owned(),
                workload: "streambot".to_owned(),
                owner: "jerred".to_owned(),
                allowed_providers: vec!["openai".to_owned()],
                allowed_models: vec!["gpt-realtime-2.1".to_owned()],
                rpm_limit: None,
                tpm_limit: None,
                expires_at: None,
                ..Default::default()
            },
            key_prefix,
            key_hash,
        )
        .await?;

    let mut config = GatewayConfig::from_env()?;
    config.upstream_urls = UpstreamUrls {
        openai: format!("http://{upstream_addr}"),
        ..UpstreamUrls::default()
    };
    config.upstream_keys = UpstreamKeys {
        openai: Some("sk-test-upstream-openai".to_owned()),
        anthropic: None,
        google: None,
        groq: None,
    };
    let config = Arc::new(config);
    let telemetry = Arc::new(TelemetryPipeline::from_config(&config, store.clone())?);
    let telemetry_sink: Arc<dyn TelemetrySink> = telemetry;
    let catalog = Arc::new(ModelCatalog::from_file(
        &PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../llm-models/src/catalog.json"),
    )?);
    let proxy_state = Arc::new(ReverseProxyState::new(
        config,
        store.clone(),
        Arc::new(PolicyEngine::new(store.clone()).with_catalog(catalog.clone())),
        catalog,
        telemetry_sink,
    )?);

    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let addr = listener.local_addr()?;
    let app = reverse_proxy_router(proxy_state);
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    Ok(RealtimeGateway {
        addr,
        plaintext_key,
        store,
    })
}

fn realtime_request(
    gateway: &RealtimeGateway,
    query: &str,
) -> Result<tokio_tungstenite::tungstenite::handshake::client::Request, Box<dyn std::error::Error>>
{
    let mut req =
        format!("ws://{}/openai/v1/realtime{query}", gateway.addr).into_client_request()?;
    req.headers_mut().insert(
        "authorization",
        http::HeaderValue::from_str(&format!("Bearer {}", gateway.plaintext_key))?,
    );
    Ok(req)
}

#[tokio::test]
async fn e2e_realtime_ws_prices_audio_tokens_into_spend() -> Result<(), Box<dyn std::error::Error>>
{
    // A realtime `response.done`: 1,000 input = 800 audio (100 cached) + 200 text (50 cached);
    // 500 output = 400 audio + 100 text.
    let response_done = json!({
        "type": "response.done",
        "response": {
            "object": "realtime.response",
            "status": "completed",
            "usage": {
                "total_tokens": 1500,
                "input_tokens": 1000,
                "output_tokens": 500,
                "input_token_details": {
                    "text_tokens": 200,
                    "audio_tokens": 800,
                    "image_tokens": 0,
                    "cached_tokens": 150,
                    "cached_tokens_details": {
                        "text_tokens": 50,
                        "audio_tokens": 100,
                        "image_tokens": 0
                    }
                },
                "output_token_details": { "text_tokens": 100, "audio_tokens": 400 }
            }
        }
    })
    .to_string();

    let upstream_listener = TcpListener::bind("127.0.0.1:0").await?;
    let upstream_addr = upstream_listener.local_addr()?;
    let upstream_done = response_done.clone();
    tokio::spawn(async move {
        if let Ok((stream, _)) = upstream_listener.accept().await
            && let Ok(mut ws) = tokio_tungstenite::accept_async(stream).await
        {
            // Two turns: each `response.create` gets one `response.done`.
            for _ in 0..2 {
                if !matches!(ws.next().await, Some(Ok(_))) {
                    return;
                }
                let _ = ws.send(Message::Text(upstream_done.clone().into())).await;
            }
            let _ = ws.close(None).await;
        }
    });

    let gateway = serve_realtime_gateway(upstream_addr).await?;

    let missing_model = tokio_tungstenite::connect_async(realtime_request(&gateway, "")?).await;
    match missing_model {
        Err(tokio_tungstenite::tungstenite::Error::Http(resp)) => {
            assert_eq!(resp.status().as_u16(), 400);
        }
        other => return Err(format!("expected HTTP 400 without ?model=, got {other:?}").into()),
    }

    let (mut client, _) =
        tokio_tungstenite::connect_async(realtime_request(&gateway, "?model=gpt-realtime-2.1")?)
            .await?;
    for _ in 0..2 {
        client
            .send(Message::Text("{\"type\":\"response.create\"}".into()))
            .await?;
        let frame = client.next().await.ok_or("missing response.done frame")??;
        assert!(frame.into_text()?.contains("response.done"));
    }
    let _ = client.close(None).await;

    let mut spend = Vec::new();
    for _ in 0..100 {
        spend = gateway
            .store
            .summarize_spend(chrono::Utc::now() - chrono::Duration::hours(1))
            .await?;
        if spend.first().is_some_and(|row| row.request_count == 2) {
            break;
        }
        sleep(Duration::from_millis(20)).await;
    }
    let row = spend
        .first()
        .ok_or("realtime session recorded no spend event")?;
    assert_eq!(row.caller, "e2e-streambot-voice");
    assert_eq!(row.provider, "openai");
    // Each response is a request of its own.
    assert_eq!(row.request_count, 2);
    assert_eq!(row.total_input_tokens, 2000);
    assert_eq!(row.total_output_tokens, 1000);
    // Per turn, per 1M: 150 text * $4 + 50 cached text * $0.40 + 700 audio * $32
    // + 100 cached audio * $0.40 + 100 text out * $24 + 400 audio out * $64 = $0.05106.
    let expected = 2.0 * (600.0 + 20.0 + 22_400.0 + 40.0 + 2_400.0 + 25_600.0) / 1_000_000.0;
    assert!(
        (row.total_cost_usd - expected).abs() < 1e-12,
        "cost {} != {expected}",
        row.total_cost_usd
    );
    Ok(())
}
