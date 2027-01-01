use axum::Router;
use llm_gateway::admin::{AdminState, router as admin_router};
use llm_gateway::catalog::ModelCatalog;
use llm_gateway::config::{GatewayConfig, UpstreamKeys, UpstreamUrls};
use llm_gateway::db::MemoryStore;
use llm_gateway::metrics::TelemetryPipeline;
use llm_gateway::policy::PolicyEngine;
use llm_gateway::reverse_proxy::{ReverseProxyState, router as reverse_proxy_router};
use llm_gateway::types::TelemetrySink;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::net::TcpListener;

pub fn load_repo_catalog() -> Result<Arc<ModelCatalog>, Box<dyn std::error::Error>> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../llm-models/src/catalog.json");
    Ok(Arc::new(ModelCatalog::from_file(&path)?))
}

pub fn build_test_config(
    openai_url: Option<String>,
) -> Result<Arc<GatewayConfig>, Box<dyn std::error::Error>> {
    let mut config = GatewayConfig::from_env()?;
    config.admin_token = Some("test-admin-secret".to_owned());
    if let Some(url) = openai_url {
        config.upstream_urls = UpstreamUrls {
            openai: url,
            ..UpstreamUrls::default()
        };
    }
    config.upstream_keys = UpstreamKeys {
        openai: Some("sk-test-upstream-openai".to_owned()),
        anthropic: None,
        google: None,
        groq: None,
    };
    Ok(Arc::new(config))
}

pub struct TestGateway {
    pub addr: SocketAddr,
    pub telemetry: Arc<TelemetryPipeline>,
}

pub async fn spawn_gateway(
    config: Arc<GatewayConfig>,
    store: Arc<MemoryStore>,
    catalog: Arc<ModelCatalog>,
    with_admin: bool,
    with_metrics: bool,
) -> Result<TestGateway, Box<dyn std::error::Error>> {
    let telemetry = Arc::new(TelemetryPipeline::from_config(&config, store.clone())?);
    let telemetry_sink: Arc<dyn TelemetrySink> = telemetry.clone();
    let policy = Arc::new(PolicyEngine::new(store.clone()).with_catalog(catalog.clone()));

    let proxy_state = Arc::new(ReverseProxyState::new(
        config.clone(),
        store.clone(),
        policy,
        catalog.clone(),
        telemetry_sink,
    )?);

    let mut app = Router::new();
    if with_metrics {
        let metrics_pipeline = telemetry.clone();
        app = app.route(
            "/metrics",
            axum::routing::get(move || {
                let m = metrics_pipeline.clone();
                async move {
                    match m.scrape_metrics().await {
                        Ok(body) => axum::response::IntoResponse::into_response((
                            [(
                                axum::http::header::CONTENT_TYPE,
                                "text/plain; version=0.0.4; charset=utf-8",
                            )],
                            body,
                        )),
                        Err(err) => llm_gateway::reverse_proxy::error_response(&err),
                    }
                }
            }),
        );
    }
    if with_admin {
        let admin_state = Arc::new(AdminState::new(config, store.clone(), store, catalog));
        app = app.merge(admin_router(admin_state));
    }
    app = app.merge(reverse_proxy_router(proxy_state));

    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let addr = listener.local_addr()?;
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    Ok(TestGateway { addr, telemetry })
}
