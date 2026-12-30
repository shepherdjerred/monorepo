use axum::Router;
use axum::http::header::CONTENT_TYPE;
use axum::response::IntoResponse;
use axum::routing::get;
use llm_gateway::admin::{AdminState, router as admin_router};
use llm_gateway::catalog::ModelCatalog;
use llm_gateway::config::GatewayConfig;
use llm_gateway::connect::{ConnectProxy, ConnectProxyState, Passthroughs};
use llm_gateway::db::{MemoryStore, PostgresStore};
use llm_gateway::lifecycle::TELEMETRY_LIMIT;
use llm_gateway::metrics::TelemetryPipeline;
use llm_gateway::policy::PolicyEngine;
use llm_gateway::reverse_proxy::{
    ReverseProxyState, error_response, router as reverse_proxy_router,
};
use llm_gateway::tls::{CertAuthority, INTERCEPTED_HOSTS};
use llm_gateway::types::admin::AdminStore;
use llm_gateway::types::{GatewayError, GatewayStore, TelemetrySink};
use std::env;
use std::process::ExitCode;
use std::sync::Arc;
use tokio::net::TcpListener;
use tokio::sync::watch;
use tracing_subscriber::EnvFilter;
use tracing_subscriber::prelude::*;

#[path = "otel/reporting.rs"]
mod reporting;

#[tokio::main]
async fn main() -> ExitCode {
    let args: Vec<String> = env::args().collect();
    if args.iter().any(|arg| arg == "--smoke") {
        let cfg = match GatewayConfig::from_env() {
            Ok(c) => c,
            Err(err) => {
                eprintln!("smoke config error: {err}");
                return ExitCode::FAILURE;
            }
        };
        if let Err(err) = ModelCatalog::from_file(&cfg.catalog_path) {
            eprintln!("smoke catalog error: {err}");
            return ExitCode::FAILURE;
        }
        return ExitCode::SUCCESS;
    }

    let _reporting = reporting::start();
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    let _ = tracing_subscriber::registry()
        .with(filter)
        .with(tracing_subscriber::fmt::layer().json())
        .with(
            sentry::integrations::tracing::ErrorLayer::new()
                .with_filter(tracing_subscriber::filter::LevelFilter::ERROR),
        )
        .try_init();

    if let Err(err) = run().await {
        tracing::error!(error = %err, "llm-gateway exited with error");
        return ExitCode::FAILURE;
    }

    ExitCode::SUCCESS
}

fn install_crypto_provider() {
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
}

async fn run() -> Result<(), GatewayError> {
    install_crypto_provider();

    let config = Arc::new(GatewayConfig::from_env()?);
    let catalog = Arc::new(ModelCatalog::from_file(&config.catalog_path)?);
    tracing::info!(
        models = catalog.len(),
        port = config.port,
        proxy_port = config.proxy_port,
        "loaded model catalog"
    );

    let (store, ledger, pool): (Arc<dyn GatewayStore>, Arc<dyn AdminStore>, _) =
        match &config.database_url {
            Some(url) => {
                let postgres = Arc::new(PostgresStore::connect_and_migrate(url).await?);
                let pool = postgres.pool().clone();
                (postgres.clone(), postgres, Some(pool))
            }
            None => {
                tracing::warn!("DATABASE_URL not set; using ephemeral in-memory store");
                let memory = Arc::new(MemoryStore::new());
                (memory.clone(), memory, None)
            }
        };

    let telemetry = Arc::new(TelemetryPipeline::from_config(&config, store.clone())?);
    let telemetry_sink: Arc<dyn TelemetrySink> = telemetry.clone();

    let cert_authority = match (&config.ca_cert_path, &config.ca_key_path) {
        (Some(cert), Some(key)) => Arc::new(CertAuthority::from_pem_files(cert, key)?),
        _ => {
            tracing::warn!(
                "CA_CERT_PATH/CA_KEY_PATH not set; generating ephemeral name-constrained CA"
            );
            let (_cert_pem, _key_pem, ca) =
                CertAuthority::generate_ephemeral_ca(&INTERCEPTED_HOSTS)?;
            Arc::new(ca)
        }
    };

    let policy = Arc::new(PolicyEngine::new(store.clone()).with_catalog(catalog.clone()));
    let proxy_state = ReverseProxyState::new(
        config.clone(),
        store.clone(),
        policy,
        catalog.clone(),
        telemetry_sink.clone(),
    )?;
    let proxy_state = Arc::new(match pool.clone() {
        Some(pool) => proxy_state.with_anthropic_batch_pool(pool)?,
        None => proxy_state,
    });
    let lifecycle = proxy_state.lifecycle.clone();
    let passthroughs = Passthroughs::load(ledger.clone()).await?;
    let mut admin_state = AdminState::new(config.clone(), store.clone(), ledger, catalog.clone())
        .with_ca_cert_pem(cert_authority.ca_cert_pem().to_owned())
        .with_anthropic_batch_proxy(&proxy_state);
    if let Some(pool) = pool {
        admin_state = admin_state.with_postgres(pool);
    }
    let admin_state = Arc::new(admin_state);

    let metrics_pipeline = telemetry.clone();
    let app: Router = Router::new()
        .route(
            "/metrics",
            get(move || {
                let metrics = metrics_pipeline.clone();
                async move {
                    match metrics.scrape_metrics().await {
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

    let connect_state = Arc::new(
        ConnectProxyState::new(cert_authority, telemetry_sink, store)?
            .with_catalog(catalog)
            .with_lifecycle(lifecycle.clone())
            .with_passthroughs(passthroughs),
    );

    let http_addr = format!("{}:{}", config.host, config.port);
    let proxy_addr = format!("{}:{}", config.proxy_host, config.proxy_port);
    let http_listener = TcpListener::bind(&http_addr)
        .await
        .map_err(|err| GatewayError::Internal(format!("failed to bind {http_addr}: {err}")))?;
    let proxy_listener = TcpListener::bind(&proxy_addr)
        .await
        .map_err(|err| GatewayError::Internal(format!("failed to bind {proxy_addr}: {err}")))?;

    tracing::info!(%http_addr, %proxy_addr, "llm-gateway listening");

    let (shutdown_tx, shutdown_rx) = watch::channel(false);

    let mut http_shutdown = shutdown_rx.clone();
    let http_handle = tokio::spawn(async move {
        axum::serve(http_listener, app)
            .with_graceful_shutdown(async move {
                let _ = http_shutdown.changed().await;
            })
            .await
            .map_err(|err| GatewayError::Internal(format!("http server error: {err}")))
    });

    let connect_shutdown = shutdown_rx;
    let connect_handle = tokio::spawn(async move {
        ConnectProxy::serve(proxy_listener, connect_state, connect_shutdown).await
    });

    wait_for_signal().await;
    tracing::info!("shutdown signal received");
    lifecycle
        .finish(&shutdown_tx, async {
            let _ = http_handle.await;
            let _ = connect_handle.await;
        })
        .await;
    telemetry.finish(TELEMETRY_LIMIT).await;
    tracing::info!("all work is on record; exiting");
    Ok(())
}

async fn wait_for_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            sig.recv().await;
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        () = ctrl_c => {}
        () = terminate => {}
    }
}
