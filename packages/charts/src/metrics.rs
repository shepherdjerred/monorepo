use std::sync::Arc;
use std::sync::atomic::Ordering;

use otel_rust::HttpTracer;
use prometheus_client::encoding::EncodeLabelSet;
use prometheus_client::encoding::text::encode;
use prometheus_client::metrics::counter::Counter;
use prometheus_client::metrics::family::Family;
use prometheus_client::metrics::gauge::Gauge;
use prometheus_client::registry::Registry;
use time::OffsetDateTime;

use crate::error::AppError;
use crate::storage::RegistryStats;

#[derive(Clone, Debug, Hash, PartialEq, Eq, EncodeLabelSet)]
pub struct HttpRequestLabels {
    pub method: String,
    pub route: String,
    pub status: u16,
}

/// What happened to an upload that would exceed the storage quota.
#[derive(Clone, Copy, Debug, Hash, PartialEq, Eq)]
pub enum QuotaDecision {
    Rejected,
    AcceptedEnforcementOff,
    AcceptedFlagUnavailable,
}

impl QuotaDecision {
    const ALL: [Self; 3] = [
        Self::Rejected,
        Self::AcceptedEnforcementOff,
        Self::AcceptedFlagUnavailable,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Rejected => "rejected",
            Self::AcceptedEnforcementOff => "accepted_enforcement_off",
            Self::AcceptedFlagUnavailable => "accepted_flag_unavailable",
        }
    }
}

#[derive(Clone, Debug, Hash, PartialEq, Eq, EncodeLabelSet)]
struct QuotaDecisionLabels {
    decision: &'static str,
}

#[derive(Clone)]
pub struct AppMetrics {
    inner: Arc<AppMetricsInner>,
    tracer: HttpTracer,
}

struct AppMetricsInner {
    registry: Registry,
    releases_total: Gauge,
    charts_total: Gauge,
    storage_bytes: Gauge,
    quota_bytes: Gauge,
    catalog_revision: Gauge,
    http_requests: Family<HttpRequestLabels, Counter>,
    dropped_spans: Counter,
    over_quota_uploads: Family<QuotaDecisionLabels, Counter>,
    quota_flag_readable: Gauge,
    quota_flag_last_read: Gauge,
    quota_enforcement_enabled: Gauge,
}

impl AppMetrics {
    pub fn new(quota_bytes: u64) -> Self {
        let mut registry = Registry::default();

        let releases_total = Gauge::default();
        let charts_total = Gauge::default();
        let storage_bytes = Gauge::default();
        let quota_gauge = Gauge::default();
        let catalog_revision = Gauge::default();
        let http_requests = Family::<HttpRequestLabels, Counter>::default();
        let dropped_spans = Counter::default();
        let over_quota_uploads = Family::<QuotaDecisionLabels, Counter>::default();
        let quota_flag_readable = Gauge::default();
        let quota_flag_last_read = Gauge::default();
        let quota_enforcement_enabled = Gauge::default();

        // Export every decision from zero: a series that first appears at one
        // shows no increase, so an alert would miss the first upload.
        for decision in QuotaDecision::ALL {
            drop(over_quota_uploads.get_or_create(&QuotaDecisionLabels {
                decision: decision.as_str(),
            }));
        }

        quota_gauge.set(i64::try_from(quota_bytes).unwrap_or(i64::MAX));

        registry.register(
            "charts_releases_total",
            "Total immutable Helm chart releases stored",
            releases_total.clone(),
        );
        registry.register(
            "charts_charts_total",
            "Total distinct Helm chart names stored",
            charts_total.clone(),
        );
        registry.register(
            "charts_storage_bytes",
            "Total bytes stored across Helm chart archives",
            storage_bytes.clone(),
        );
        registry.register(
            "charts_quota_bytes",
            "Configured storage quota in bytes for Helm chart archives",
            quota_gauge.clone(),
        );
        registry.register(
            "charts_catalog_revision",
            "Monotonic catalog revision incremented on every new release",
            catalog_revision.clone(),
        );
        // Note: `prometheus-client` automatically suffixes Counter metrics with `_total`.
        registry.register(
            "charts_http_requests",
            "Total HTTP requests handled by method, route, and status",
            http_requests.clone(),
        );
        registry.register(
            "charts_dropped_spans",
            "Request trace spans lost to a full queue or a failed export",
            dropped_spans.clone(),
        );
        registry.register(
            "charts_over_quota_uploads",
            "Uploads that would exceed the storage quota, by decision",
            over_quota_uploads.clone(),
        );
        registry.register(
            "charts_quota_flag_readable",
            "Whether the last periodic read of the quota enforcement flag succeeded",
            quota_flag_readable.clone(),
        );
        registry.register(
            "charts_quota_flag_last_read_timestamp_seconds",
            "Unix time of the last successful periodic read of the flag, or 0 before one",
            quota_flag_last_read.clone(),
        );
        registry.register(
            "charts_quota_enforcement_enabled",
            "Whether over-quota uploads are refused; 0 while the flag is unreadable",
            quota_enforcement_enabled.clone(),
        );

        Self {
            inner: Arc::new(AppMetricsInner {
                registry,
                releases_total,
                charts_total,
                storage_bytes,
                quota_bytes: quota_gauge,
                catalog_revision,
                http_requests,
                dropped_spans,
                over_quota_uploads,
                quota_flag_readable,
                quota_flag_last_read,
                quota_enforcement_enabled,
            }),
            tracer: HttpTracer::disabled(),
        }
    }

    /// Reports the spans `tracer` loses.
    #[must_use]
    pub fn with_tracer(self, tracer: HttpTracer) -> Self {
        Self { tracer, ..self }
    }

    pub fn record_request(&self, method: &str, route: &str, status: u16) {
        self.inner
            .http_requests
            .get_or_create(&HttpRequestLabels {
                method: method.to_owned(),
                route: route.to_owned(),
                status,
            })
            .inc();
    }

    pub fn record_quota_decision(&self, decision: QuotaDecision) {
        self.inner
            .over_quota_uploads
            .get_or_create(&QuotaDecisionLabels {
                decision: decision.as_str(),
            })
            .inc();
    }

    /// Records one periodic flag read; `None` is a failed one. Enforcement then
    /// shows as off, because an over-quota upload would be accepted.
    pub fn record_quota_flag_read(&self, enabled: Option<bool>) {
        let inner = &self.inner;
        inner.quota_flag_readable.set(i64::from(enabled.is_some()));
        inner
            .quota_enforcement_enabled
            .set(i64::from(enabled == Some(true)));
        if enabled.is_some() {
            inner
                .quota_flag_last_read
                .set(OffsetDateTime::now_utc().unix_timestamp());
        }
    }

    pub fn encode_with_stats(
        &self,
        stats: RegistryStats,
        quota_bytes: u64,
    ) -> Result<String, AppError> {
        self.inner.charts_total.set(stats.chart_count);
        self.inner.releases_total.set(stats.release_count);
        self.inner.storage_bytes.set(stats.total_bytes);
        self.inner
            .quota_bytes
            .set(i64::try_from(quota_bytes).unwrap_or(i64::MAX));
        self.inner.catalog_revision.set(stats.catalog_revision);
        // The tracer keeps the total, which only grows.
        self.inner
            .dropped_spans
            .inner()
            .store(self.tracer.dropped_spans(), Ordering::Relaxed);

        let mut buffer = String::new();
        encode(&mut buffer, &self.inner.registry)
            .map_err(|err| AppError::Internal(format!("prometheus encode failed: {err}")))?;
        Ok(buffer)
    }
}
