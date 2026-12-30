use std::net::SocketAddr;
use std::process::ExitCode;

use charts::config::{Config, DEFAULT_STATIC_DIR, resolve_static_dir};
use charts::metrics::AppMetrics;
use charts::quota::{FLAG_CHECK_PERIOD, QuotaGate};
use charts::routes::{AppState, build_router};
use charts::smoke::run_smoke;
use charts::storage::ChartStore;
use otel_rust::{HttpTracer, Sampler};
use tokio::net::TcpListener;
use tracing_subscriber::EnvFilter;
use tracing_subscriber::prelude::*;

mod reporting;

#[tokio::main]
async fn main() -> ExitCode {
    let _reporting = reporting::start();
    init_tracing();

    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|arg| arg == "--smoke") {
        let configured_static = std::env::var("CHARTS_STATIC_DIR").ok();
        let static_dir =
            resolve_static_dir(configured_static.as_deref().or(Some(DEFAULT_STATIC_DIR)));
        return match run_smoke(&static_dir).await {
            Ok(()) => {
                tracing::info!("charts smoke suite passed");
                ExitCode::SUCCESS
            }
            Err(err) => {
                tracing::error!(error = %err, "charts smoke suite failed");
                ExitCode::FAILURE
            }
        };
    }

    if let Err(err) = run_server().await {
        tracing::error!(error = %err, "charts server failed");
        return ExitCode::FAILURE;
    }

    ExitCode::SUCCESS
}

fn init_tracing() {
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    let _ = tracing_subscriber::registry()
        .with(filter)
        .with(tracing_subscriber::fmt::layer().with_target(false))
        .with(
            sentry::integrations::tracing::ErrorLayer::new()
                .with_filter(tracing_subscriber::filter::LevelFilter::ERROR),
        )
        .try_init();
}

async fn run_server() -> Result<(), String> {
    let config = Config::from_env().map_err(|err| err.to_string())?;
    let tracer = HttpTracer::from_env("charts", Sampler::ALL);
    let metrics = AppMetrics::new(config.quota_bytes).with_tracer(tracer.clone());
    let quota_gate = QuotaGate::new(
        config.quota_bytes,
        config.quota_enforcement,
        metrics.clone(),
    );
    tokio::spawn(quota_gate.clone().watch_flag(FLAG_CHECK_PERIOD));
    let store = ChartStore::open(&config.data_dir, quota_gate).map_err(|err| err.to_string())?;

    let bind_str = format!("{}:{}", config.host, config.port);
    let addr: SocketAddr = bind_str
        .parse()
        .map_err(|err| format!("invalid listen address '{bind_str}': {err}"))?;

    let listener = TcpListener::bind(addr)
        .await
        .map_err(|err| format!("failed binding {addr}: {err}"))?;
    let bound_addr = listener
        .local_addr()
        .map_err(|err| format!("failed querying bound address: {err}"))?;

    let shutdown = shutdown_signal();
    tracing::info!(
        listen = %bound_addr,
        data_dir = %config.data_dir.display(),
        static_dir = %config.static_dir.display(),
        basic_auth_enabled = config.basic_auth.is_some(),
        yank_enabled = config.yank_token.is_some(),
        reference_check_configured = config.reference_checker.is_configured(),
        "charts registry listening"
    );

    let app = tracer.instrument(build_router(AppState {
        store,
        metrics,
        basic_auth: config.basic_auth,
        yank_token: config.yank_token,
        reference_checker: config.reference_checker,
        static_dir: config.static_dir,
    }));

    let served = axum::serve(listener, app)
        .with_graceful_shutdown(shutdown)
        .await
        .map_err(|err| format!("http server error: {err}"));
    tracer.shutdown().await;
    served
}

/// Completes on `SIGTERM` or Ctrl-C. `SIGTERM` is handled from this call on, not
/// from the first poll: until then it would kill the process without a drain.
fn shutdown_signal() -> impl Future<Output = ()> {
    #[cfg(unix)]
    let sigterm = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate());

    async move {
        let ctrl_c = async {
            let _ = tokio::signal::ctrl_c().await;
        };

        #[cfg(unix)]
        let terminate = async {
            if let Ok(mut sigterm) = sigterm {
                let _ = sigterm.recv().await;
            } else {
                std::future::pending::<()>().await;
            }
        };

        #[cfg(not(unix))]
        let terminate = std::future::pending::<()>();

        tokio::select! {
            () = ctrl_c => {},
            () = terminate => {},
        }
        tracing::info!("shutdown signal received");
    }
}
