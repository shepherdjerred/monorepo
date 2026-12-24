use axum::Router;
use axum::http::header::CONTENT_TYPE;
use axum::response::IntoResponse;
use axum::routing::{get, post};
use llm_gateway::admin::{AdminState, router as admin_router};
use llm_gateway::auth::generate_virtual_key;
use llm_gateway::catalog::ModelCatalog;
use llm_gateway::config::{GatewayConfig, UpstreamKeys, UpstreamUrls};
use llm_gateway::connect::{ConnectProxy, ConnectProxyState};
use llm_gateway::db::MemoryStore;
use llm_gateway::db_usage::SessionUsageQuery;
use llm_gateway::metrics::TelemetryPipeline;
use llm_gateway::policy::PolicyEngine;
use llm_gateway::reverse_proxy::{
    ReverseProxyState, error_response, router as reverse_proxy_router,
};
use llm_gateway::tls::{CertAuthority, INTERCEPTED_HOSTS};
use llm_gateway::types::{
    BillingMode, BudgetPeriod, CostBasis, CreateVirtualKeyInput, GatewayStore, ModelAlias,
    Provider, TelemetrySink, TraceQuery, TurnFilter,
};
use rcgen::{CertificateParams, DnType, KeyPair, SanType};
use rustls::RootCertStore;
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer, ServerName};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;
use tokio::time::{Duration, sleep};
use tokio_rustls::{TlsAcceptor, TlsConnector};

fn crypto_provider() -> rustls::crypto::CryptoProvider {
    rustls::crypto::aws_lc_rs::default_provider()
}

fn load_repo_catalog() -> Result<Arc<ModelCatalog>, Box<dyn std::error::Error>> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../llm-models/src/catalog.json");
    Ok(Arc::new(ModelCatalog::from_file(&path)?))
}

#[tokio::test]
async fn e2e_reverse_proxy_alias_budget_metrics_and_admin() -> Result<(), Box<dyn std::error::Error>>
{
    let _ = crypto_provider().install_default();
    let seen_models: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let seen_models_srv = seen_models.clone();

    let upstream_app = Router::new().route(
        "/v1/responses",
        post(move |axum::Json(body): axum::Json<Value>| {
            let captured = seen_models_srv.clone();
            async move {
                if let Some(m) = body.get("model").and_then(Value::as_str)
                    && let Ok(mut guard) = captured.lock()
                {
                    guard.push(m.to_owned());
                }
                let sse = concat!(
                    "event: response.completed\n",
                    "data: {\"type\":\"response.completed\",\"response\":{\"model\":\"gpt-6-luna\",\"usage\":{\"input_tokens\":1000,\"input_tokens_details\":{\"cached_tokens\":200},\"output_tokens\":500,\"output_tokens_details\":{\"reasoning_tokens\":0},\"total_tokens\":1500}}}\n\n"
                );
                ([(CONTENT_TYPE, "text/event-stream")], sse)
            }
        }),
    );

    let upstream_listener = TcpListener::bind("127.0.0.1:0").await?;
    let upstream_addr = upstream_listener.local_addr()?;
    tokio::spawn(async move {
        let _ = axum::serve(upstream_listener, upstream_app).await;
    });

    let catalog = load_repo_catalog()?;
    let store = Arc::new(MemoryStore::new());
    let (plaintext_key, key_prefix, key_hash) = generate_virtual_key();
    let vk = store
        .create_virtual_key(
            CreateVirtualKeyInput {
                name: "e2e-hermes".to_owned(),
                workload: "hermes".to_owned(),
                owner: "jerred".to_owned(),
                allowed_providers: vec!["openai".to_owned()],
                allowed_models: vec!["fast".to_owned(), "gpt-6-luna".to_owned()],
                rpm_limit: Some(100),
                tpm_limit: None,
                expires_at: None,
                ..Default::default()
            },
            key_prefix,
            key_hash,
        )
        .await?;

    store
        .upsert_alias(ModelAlias {
            alias: "fast".to_owned(),
            target_provider: Provider::Openai.into(),
            target_model: "gpt-6-luna".to_owned(),
            fallback_provider: None,
            fallback_model: None,
            fallback_chain: Vec::new(),
            retry_on_statuses: Vec::new(),
            enabled: true,
            updated_at: chrono::Utc::now(),
        })
        .await?;

    // $0.0002 hard budget: 1st request ($0.000332) succeeds and puts spend over $0.0002, 2nd is rejected 429.
    store
        .upsert_budget(vk.id, BudgetPeriod::Daily, None, 0.0002)
        .await?;

    let mut config = GatewayConfig::from_env()?;
    config.admin_token = Some("test-admin-secret".to_owned());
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
    let telemetry_sink: Arc<dyn TelemetrySink> = telemetry.clone();
    let policy = Arc::new(PolicyEngine::new(store.clone()));

    let proxy_state = Arc::new(ReverseProxyState::new(
        config.clone(),
        store.clone(),
        policy,
        catalog.clone(),
        telemetry_sink,
    )?);
    let admin_state = Arc::new(AdminState::new(
        config,
        store.clone(),
        store.clone(),
        catalog,
    ));

    let metrics_pipeline = telemetry.clone();
    let app = Router::new()
        .route(
            "/metrics",
            get(move || {
                let m = metrics_pipeline.clone();
                async move {
                    match m.render_metrics() {
                        Ok(body) => (
                            [(CONTENT_TYPE, "text/plain; version=0.0.4; charset=utf-8")],
                            body,
                        )
                            .into_response(),
                        Err(err) => error_response(&err),
                    }
                }
            }),
        )
        .merge(admin_router(admin_state))
        .merge(reverse_proxy_router(proxy_state));

    let gw_listener = TcpListener::bind("127.0.0.1:0").await?;
    let gw_addr = gw_listener.local_addr()?;
    tokio::spawn(async move {
        let _ = axum::serve(gw_listener, app).await;
    });

    let client = reqwest::Client::new();
    let resp1 = client
        .post(format!("http://{gw_addr}/openai/v1/responses"))
        .bearer_auth(&plaintext_key)
        .header(
            "traceparent",
            "00-0123456789abcdef0123456789abcdef-1111222233334444-01",
        )
        .header("x-llm-subject-kind", "system")
        .header("x-llm-subject-id", "e2e-test")
        .header("x-llm-launch-id", "rp-launch-1")
        .header("x-hc-terminal", "t12a")
        .header("x-agent-key", "claude-code:rp-1")
        .json(&json!({ "model": "fast", "input": "hello" }))
        .send()
        .await?;
    assert_eq!(resp1.status(), reqwest::StatusCode::OK);
    let body1 = resp1.text().await?;
    assert!(body1.contains("response.completed"));

    {
        let guard = seen_models
            .lock()
            .map_err(|_| std::io::Error::other("mutex poisoned"))?;
        assert_eq!(guard.as_slice(), &["gpt-6-luna"]);
    }

    // Second request must be blocked by daily hard budget.
    let resp2 = client
        .post(format!("http://{gw_addr}/openai/v1/responses"))
        .bearer_auth(&plaintext_key)
        .json(&json!({ "model": "fast", "input": "second" }))
        .send()
        .await?;
    assert_eq!(resp2.status(), reqwest::StatusCode::TOO_MANY_REQUESTS);

    // Wait briefly for TelemetryPipeline background worker to flush metrics + archive index.
    for _ in 0..20 {
        if !store.query_traces(TraceQuery::default()).await?.is_empty() {
            break;
        }
        sleep(Duration::from_millis(25)).await;
    }

    let metrics_resp = client
        .get(format!("http://{gw_addr}/metrics"))
        .send()
        .await?
        .text()
        .await?;
    assert!(metrics_resp.contains("gateway_llm_requests_total"));
    assert!(metrics_resp.contains("gateway_llm_tokens_total"));
    assert!(metrics_resp.contains("gateway_budget_rejected_total"));

    let traces_resp: Value = client
        .get(format!(
            "http://{gw_addr}/admin/v1/traces?launch_id=rp-launch-1&agent_key=claude-code:rp-1"
        ))
        .bearer_auth("test-admin-secret")
        .send()
        .await?
        .json()
        .await?;
    let trace_items = traces_resp
        .as_array()
        .ok_or("expected array from /admin/v1/traces")?;
    assert_eq!(trace_items.len(), 1);
    assert_eq!(
        trace_items[0].get("trace_id").and_then(Value::as_str),
        Some("0123456789abcdef0123456789abcdef")
    );
    assert_eq!(
        trace_items[0].get("launch_id").and_then(Value::as_str),
        Some("rp-launch-1")
    );
    assert_eq!(
        trace_items[0].get("hc_terminal").and_then(Value::as_str),
        Some("t12a")
    );
    assert_eq!(
        trace_items[0].get("agent_key").and_then(Value::as_str),
        Some("claude-code:rp-1")
    );

    let sessions_resp: Value = client
        .get(format!(
            "http://{gw_addr}/admin/v1/usage/sessions?launch_ids=rp-launch-1"
        ))
        .bearer_auth("test-admin-secret")
        .send()
        .await?
        .json()
        .await?;
    let session_items = sessions_resp
        .as_array()
        .ok_or("expected array from /admin/v1/usage/sessions")?;
    assert_eq!(session_items.len(), 1);
    assert_eq!(
        session_items[0].get("launch_id").and_then(Value::as_str),
        Some("rp-launch-1")
    );
    assert_eq!(
        session_items[0].get("hc_terminal").and_then(Value::as_str),
        Some("t12a")
    );
    assert_eq!(
        session_items[0].get("agent_key").and_then(Value::as_str),
        Some("claude-code:rp-1")
    );
    assert_eq!(
        session_items[0]
            .get("last_trace_id")
            .and_then(Value::as_str),
        Some("0123456789abcdef0123456789abcdef")
    );

    telemetry.finish(Duration::ZERO).await;
    Ok(())
}

#[tokio::test]
async fn e2e_connect_proxy_captures_muse_quota_and_trace() -> Result<(), Box<dyn std::error::Error>>
{
    let _ = crypto_provider().install_default();

    // Generate ephemeral name-constrained CA for proxy & test upstream.
    let (_ca_cert_pem, _ca_key_pem, ca) = CertAuthority::generate_ephemeral_ca(&INTERCEPTED_HOSTS)?;
    let ca = Arc::new(ca);

    // Sign a mock upstream cert for api.meta.ai using a separate self-signed test root so upstream TLS is verified cleanly.
    let mut root_params = CertificateParams::default();
    root_params.is_ca = rcgen::IsCa::Ca(rcgen::BasicConstraints::Unconstrained);
    root_params
        .distinguished_name
        .push(DnType::CommonName, "Test Upstream Root");
    let root_key = KeyPair::generate()?;
    let root_cert = root_params.self_signed(&root_key)?;

    let mut leaf_params = CertificateParams::new(vec!["api.meta.ai".to_owned()])?;
    leaf_params.subject_alt_names = vec![SanType::DnsName("api.meta.ai".try_into()?)];
    let leaf_key = KeyPair::generate()?;
    let leaf_cert = leaf_params.signed_by(&leaf_key, &root_cert, &root_key)?;

    let upstream_server_cfg = Arc::new(
        rustls::ServerConfig::builder_with_provider(Arc::new(crypto_provider()))
            .with_safe_default_protocol_versions()?
            .with_no_client_auth()
            .with_single_cert(
                vec![CertificateDer::from(leaf_cert.der().to_vec())],
                PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(leaf_key.serialize_der())),
            )?,
    );
    let upstream_acceptor = TlsAcceptor::from(upstream_server_cfg);

    let upstream_listener = TcpListener::bind("127.0.0.1:0").await?;
    let upstream_addr = upstream_listener.local_addr()?;
    tokio::spawn(async move {
        if let Ok((stream, _)) = upstream_listener.accept().await
            && let Ok(mut tls_stream) = upstream_acceptor.accept(stream).await
        {
            let mut buf = [0u8; 4096];
            let _ = tls_stream.read(&mut buf).await;
            let sse = concat!(
                "event: response.completed\n",
                "data: {\"type\":\"response.completed\",\"response\":{\"model\":\"muse-wonder-1.0-contributor\",\"usage\":{\"input_tokens\":100,\"input_tokens_details\":{\"cached_tokens\":20},\"output_tokens\":25,\"output_tokens_details\":{\"reasoning_tokens\":5},\"total_tokens\":125}}}\n\n",
                "event: response.subscription_usage\n",
                "data: {\"type\":\"response.subscription_usage\",\"tier\":\"Muse Code High Usage\",\"window\":{\"used_percent\":11,\"window_duration_mins\":300,\"resets_at\":1797417112},\"weekly\":{\"used_percent\":19,\"resets_at\":1797811200}}\n\n"
            );
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                sse.len(),
                sse
            );
            let _ = tls_stream.write_all(resp.as_bytes()).await;
            let _ = tls_stream.shutdown().await;
        }
    });

    // Build upstream ClientConfig trusting the mock upstream root.
    let mut upstream_roots = RootCertStore::empty();
    upstream_roots.add(CertificateDer::from(root_cert.der().to_vec()))?;
    let upstream_client_cfg = Arc::new(
        rustls::ClientConfig::builder_with_provider(Arc::new(crypto_provider()))
            .with_safe_default_protocol_versions()?
            .with_root_certificates(upstream_roots)
            .with_no_client_auth(),
    );

    let config = Arc::new(GatewayConfig::from_env()?);
    let store = Arc::new(MemoryStore::new());
    let telemetry = Arc::new(TelemetryPipeline::from_config(&config, store.clone())?);
    let catalog = load_repo_catalog()?;

    let mut overrides = HashMap::new();
    overrides.insert("api.meta.ai".to_owned(), upstream_addr);

    let connect_state = Arc::new(
        ConnectProxyState::new(ca.clone(), telemetry.clone(), store.clone())?
            .with_upstream_overrides(overrides)
            .with_upstream_client_config(upstream_client_cfg)
            .with_catalog(catalog),
    );

    let proxy_listener = TcpListener::bind("127.0.0.1:0").await?;
    let proxy_addr = proxy_listener.local_addr()?;
    let (shutdown_tx, shutdown_rx) = watch::channel(false);
    let proxy_task = tokio::spawn(async move {
        let _ = ConnectProxy::serve(proxy_listener, connect_state, shutdown_rx).await;
    });

    // Client connects through CONNECT proxy trusting the gateway's name-constrained CA,
    // sending structured v1 Proxy-Authorization attribution credentials.
    let mut tcp = TcpStream::connect(proxy_addr).await?;
    let proxy_creds = base64::Engine::encode(
        &base64::engine::general_purpose::STANDARD,
        "desktop:v1.lid=e2e-launch-1.tid=t16w.ak=antigravity%3Ae2e-agent.cli=muse",
    );
    let connect_req = format!(
        "CONNECT api.meta.ai:443 HTTP/1.1\r\nHost: api.meta.ai:443\r\nProxy-Authorization: Basic {proxy_creds}\r\n\r\n"
    );
    tcp.write_all(connect_req.as_bytes()).await?;
    let mut connect_buf = [0u8; 512];
    let n = tcp.read(&mut connect_buf).await?;
    let connect_head = std::str::from_utf8(&connect_buf[..n])?;
    assert!(connect_head.starts_with("HTTP/1.1 200"));

    let mut client_roots = RootCertStore::empty();
    client_roots.add(ca.ca_cert_der().clone())?;
    let client_cfg = Arc::new(
        rustls::ClientConfig::builder_with_provider(Arc::new(crypto_provider()))
            .with_safe_default_protocol_versions()?
            .with_root_certificates(client_roots)
            .with_no_client_auth(),
    );
    let connector = TlsConnector::from(client_cfg);
    let server_name = ServerName::try_from("api.meta.ai")?;
    let mut tls_stream = connector.connect(server_name, tcp).await?;

    let req_body = r#"{"model":"muse-wonder-1.0-contributor","input":"ok"}"#;
    let http_req = format!(
        "POST /v1/responses HTTP/1.1\r\nHost: api.meta.ai\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        req_body.len(),
        req_body
    );
    tls_stream.write_all(http_req.as_bytes()).await?;

    let mut resp_bytes = Vec::new();
    tls_stream.read_to_end(&mut resp_bytes).await?;
    let resp_str = String::from_utf8_lossy(&resp_bytes);
    assert!(resp_str.contains("200 OK"));
    assert!(resp_str.contains("response.subscription_usage"));

    for _ in 0..20 {
        if !store.list_quotas().await?.is_empty()
            && !store.query_traces(TraceQuery::default()).await?.is_empty()
        {
            break;
        }
        sleep(Duration::from_millis(25)).await;
    }

    let quotas = store.list_quotas().await?;
    assert_eq!(quotas.len(), 1);
    assert_eq!(quotas[0].provider, Provider::Meta.into());
    assert_eq!(quotas[0].windows.len(), 2);

    let traces = store
        .query_traces(TraceQuery {
            launch_id: Some("e2e-launch-1".to_owned()),
            agent_key: Some("antigravity:e2e-agent".to_owned()),
            filter: TurnFilter {
                host: vec!["desktop".to_owned()],
                ..TurnFilter::default()
            },
            ..Default::default()
        })
        .await?;
    assert_eq!(traces.len(), 1);
    assert_eq!(traces[0].provider, Provider::Meta.into());
    assert_eq!(traces[0].launch_id.as_deref(), Some("e2e-launch-1"));
    assert_eq!(traces[0].hc_terminal.as_deref(), Some("t16w"));
    assert_eq!(
        traces[0].agent_key.as_deref(),
        Some("antigravity:e2e-agent")
    );
    assert_eq!(traces[0].billing_mode, BillingMode::Subscription);
    assert_eq!(traces[0].model, "muse-wonder-1.0-contributor");
    assert_eq!(traces[0].cost_basis, Some(CostBasis::ApiEquivalent));
    assert_eq!(
        traces[0].cost_basis_model.as_deref(),
        Some("muse-wonder-1.0")
    );
    assert!((traces[0].cost_usd - 0.000824).abs() < 1e-12);
    assert_eq!(traces[0].input_tokens, 100);
    assert_eq!(traces[0].output_tokens, 25);
    let spend = store
        .summarize_spend(chrono::Utc::now() - chrono::Duration::minutes(1))
        .await?;
    assert_eq!(spend.len(), 1);
    assert_eq!(spend[0].billing_mode, "subscription");
    assert_eq!(spend[0].unpriced_request_count, 0);
    assert!((spend[0].total_cost_usd - 0.000824).abs() < 1e-12);

    let usage = store
        .summarize_session_usage(SessionUsageQuery::with_since(
            chrono::Utc::now() - chrono::Duration::hours(1),
        ))
        .await?;
    assert_eq!(usage.len(), 1);
    assert_eq!(usage[0].launch_id.as_deref(), Some("e2e-launch-1"));
    assert_eq!(usage[0].hc_terminal.as_deref(), Some("t16w"));
    assert_eq!(usage[0].agent_key.as_deref(), Some("antigravity:e2e-agent"));
    assert_eq!(usage[0].host, "desktop");
    assert_eq!(usage[0].latest_model, "muse-wonder-1.0-contributor");
    assert_eq!(usage[0].turn_count, 1);
    assert_eq!(usage[0].input_tokens, 100);
    assert_eq!(usage[0].cached_input_tokens, 20);
    assert_eq!(usage[0].output_tokens, 25);
    assert_eq!(usage[0].reasoning_tokens, 5);

    let _ = shutdown_tx.send(true);
    let _ = proxy_task.await;
    telemetry.finish(Duration::ZERO).await;
    Ok(())
}
