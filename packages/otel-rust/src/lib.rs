//! Request tracing for first-party Rust HTTP services: one OTLP/HTTP JSON span
//! per request, in the format `llm-gateway` already sends to `alloy-gateway`.
//!
//! Telemetry never waits on the serving path or holds it up:
//!
//! - A request hands its finished span to a bounded queue without waiting. A
//!   full queue drops the span and counts it.
//! - Export runs on its own thread and runtime, so a stuck DNS lookup or
//!   collector cannot occupy the server's workers or delay its exit.
//! - A failed batch is dropped, never retried, and [`HttpTracer::shutdown`] has
//!   a fixed time limit.
//!
//! A span holds the method, the route template and the status. It never holds a
//! path, query, header, credential or address.

mod export;
mod http;
mod span;
#[cfg(feature = "testing")]
pub mod testing;

use std::sync::Arc;
use std::time::Duration;

use axum::Router;

use crate::export::Exporter;

/// How long [`HttpTracer::shutdown`] may wait for queued spans to be sent.
pub const SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(1);

/// Records requests of the routers it instruments. Cloning is cheap.
#[derive(Clone)]
pub struct HttpTracer {
    enabled: Option<Enabled>,
}

#[derive(Clone)]
struct Enabled {
    exporter: Arc<Exporter>,
    sampler: Sampler,
}

/// The share of requests recorded when the caller has not already decided.
/// Server errors are always recorded.
#[derive(Clone, Copy, Debug)]
pub struct Sampler {
    percent: u8,
}

impl Sampler {
    pub const ALL: Self = Self { percent: 100 };

    /// `percent` above 100 means every request.
    #[must_use]
    pub const fn percent(percent: u8) -> Self {
        Self { percent }
    }

    /// Deterministic per trace, so services with the same rate agree on it.
    fn keeps(self, trace_id: u128) -> bool {
        trace_id % 100 < u128::from(self.percent)
    }
}

impl HttpTracer {
    /// Reads `OTEL_EXPORTER_OTLP_ENDPOINT` and `OTEL_SERVICE_NAME`. Without an
    /// endpoint nothing is recorded.
    #[must_use]
    pub fn from_env(default_service_name: &str, sampler: Sampler) -> Self {
        let env = |name| {
            std::env::var(name)
                .ok()
                .map(|value| value.trim().to_owned())
                .filter(|value| !value.is_empty())
        };
        let service_name =
            env("OTEL_SERVICE_NAME").unwrap_or_else(|| default_service_name.to_owned());
        env("OTEL_EXPORTER_OTLP_ENDPOINT").map_or_else(Self::disabled, |endpoint| {
            Self::start(&endpoint, &service_name, sampler)
        })
    }

    #[must_use]
    pub const fn disabled() -> Self {
        Self { enabled: None }
    }

    /// Starts exporting to `<endpoint>/v1/traces`. Nothing here connects, and a
    /// tracer that cannot start logs why and records nothing: telemetry must
    /// not stop a service from starting.
    #[must_use]
    pub fn start(endpoint: &str, service_name: &str, sampler: Sampler) -> Self {
        match Exporter::start(endpoint, service_name) {
            Ok(exporter) => Self {
                enabled: Some(Enabled {
                    exporter: Arc::new(exporter),
                    sampler,
                }),
            },
            Err(err) => {
                tracing::error!(error = %err, "request tracing is disabled");
                Self::disabled()
            }
        }
    }

    /// Records the requests `router` handles, except probes and scrapes. Apply
    /// it to the finished router, so it sees every route and the fallback.
    pub fn instrument(&self, router: Router) -> Router {
        match &self.enabled {
            Some(enabled) => router.layer(axum::middleware::from_fn_with_state(
                enabled.clone(),
                http::record_request,
            )),
            None => router,
        }
    }

    /// Spans dropped because the queue was full or an export failed.
    #[must_use]
    pub fn dropped_spans(&self) -> u64 {
        self.enabled
            .as_ref()
            .map_or(0, |enabled| enabled.exporter.dropped())
    }

    /// Sends the queued spans, giving up after [`SHUTDOWN_TIMEOUT`].
    pub async fn shutdown(&self) {
        let Some(enabled) = &self.enabled else {
            return;
        };
        if !enabled.exporter.flush(SHUTDOWN_TIMEOUT).await {
            tracing::warn!("queued spans were not exported before shutdown");
        }
    }
}
