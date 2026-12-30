//! Child-process gateway launcher for `tests/memory_bounds.rs`.
//!
//! Runs only the gateway in its own process, configured with the allocator and Tokio worker
//! settings from `Dockerfile`, so memory measurements exclude callers and mock providers.

use axum::Router;
use llm_gateway::auth::generate_virtual_key;
use llm_gateway::catalog::ModelCatalog;
use llm_gateway::config::GatewayConfig;
use llm_gateway::connect::{ConnectProxy, ConnectProxyState};
use llm_gateway::db::MemoryStore;
use llm_gateway::metrics::TelemetryPipeline;
use llm_gateway::policy::PolicyEngine;
use llm_gateway::reverse_proxy::{ReverseProxyState, router};
use llm_gateway::tls::CertAuthority;
use llm_gateway::types::{CreateVirtualKeyInput, GatewayStore};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::io::AsyncReadExt;
use tokio::net::TcpListener;
use tokio::sync::watch;

pub type TestResult<T = ()> = Result<T, Box<dyn std::error::Error>>;

/// Set in the process that is only the gateway.
pub const GATEWAY_ONLY: &str = "MEMORY_BOUNDS_GATEWAY";
pub const HOST: &str = "chatgpt.com";

/// What the gateway's process is told to begin with.
#[derive(Serialize, Deserialize)]
pub struct Setup {
    pub ca_cert: String,
    pub ca_key: String,
    pub upstream: SocketAddr,
    pub mocks: String,
}

/// Where the gateway listens, and a key for it.
#[derive(Serialize, Deserialize)]
pub struct Addresses {
    pub proxy: String,
    pub http: String,
    pub key: String,
}

pub fn trusting(ca: &CertAuthority) -> TestResult<Arc<rustls::ClientConfig>> {
    let mut roots = rustls::RootCertStore::empty();
    roots.add(ca.ca_cert_der().clone())?;
    let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
    let config = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()?
        .with_root_certificates(roots)
        .with_no_client_auth();
    Ok(Arc::new(config))
}

/// What the image sets that decides how much freed memory is kept.
pub fn image_settings() -> TestResult<Vec<(&'static str, String)>> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("Dockerfile");
    let dockerfile = std::fs::read_to_string(path)?;
    let setting = |name: &'static str| {
        let mut words = dockerfile.split_whitespace();
        let value = words.find_map(|word| word.strip_prefix(name)?.strip_prefix('='));
        let value = value.ok_or_else(|| format!("the Dockerfile does not set {name}"))?;
        Ok((name, value.to_owned()))
    };
    ["MALLOC_ARENA_MAX", "TOKIO_WORKER_THREADS"]
        .into_iter()
        .map(setting)
        .collect()
}

pub async fn serve(app: Router) -> TestResult<String> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let url = format!("http://{}", listener.local_addr()?);
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    Ok(url)
}

/// The gateway alone, until the process that started it is gone.
pub async fn run_gateway() -> TestResult {
    let mut line = String::new();
    std::io::stdin().read_line(&mut line)?;
    let setup: Setup = serde_json::from_str(&line)?;
    let ca = CertAuthority::from_pem_strs(&setup.ca_cert, &setup.ca_key)?;
    let trusting = trusting(&ca)?;

    let mut config = GatewayConfig::from_env()?;
    config.seaweedfs_endpoint = Some(setup.mocks.clone());
    config.seaweedfs_access_key = Some("test".to_owned());
    config.seaweedfs_secret_key = Some("test".to_owned());
    config.otlp_endpoint = Some(setup.mocks.clone());
    config.upstream_urls.openai.clone_from(&setup.mocks);
    config.upstream_keys.openai = Some("test".to_owned());
    config.upstream_urls.anthropic = setup.mocks;
    config.upstream_keys.anthropic = Some("test".to_owned());
    let config = Arc::new(config);
    let catalog = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let catalog = catalog.join("../llm-models/src/catalog.json");
    let catalog = Arc::new(ModelCatalog::from_file(&catalog)?);
    let store = Arc::new(MemoryStore::new());
    let telemetry = Arc::new(TelemetryPipeline::from_config(&config, store.clone())?);

    let state = ConnectProxyState::new(Arc::new(ca), telemetry.clone(), store.clone())?
        .with_upstream_overrides(HashMap::from([(HOST.to_owned(), setup.upstream)]))
        .with_upstream_client_config(trusting)
        .with_catalog(catalog.clone());
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let proxy = listener.local_addr()?.to_string();
    tokio::spawn(async move {
        let (_running, shutdown) = watch::channel(false);
        let _ = ConnectProxy::serve(listener, Arc::new(state), shutdown).await;
    });

    let (key, prefix, hash) = generate_virtual_key();
    let input = CreateVirtualKeyInput {
        name: "crafted".to_owned(),
        ..CreateVirtualKeyInput::default()
    };
    store.create_virtual_key(input, prefix, hash).await?;
    let policy = Arc::new(PolicyEngine::new(store.clone()).with_catalog(catalog.clone()));
    let state = ReverseProxyState::new(config, store, policy, catalog, telemetry)?;
    let http = serve(router(Arc::new(state))).await?;
    println!(
        "{}",
        serde_json::to_string(&Addresses { proxy, http, key })?
    );
    // This ends when the other process does.
    let mut rest = Vec::new();
    tokio::io::stdin().read_to_end(&mut rest).await?;
    Ok(())
}
