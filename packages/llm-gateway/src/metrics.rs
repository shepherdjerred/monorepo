mod body_memory;
mod dispatch;
mod labels;

use crate::archive::ArchiveClient;
use crate::config::GatewayConfig;
use crate::otel::OtlpTraceExporter;
use crate::types::body_cut::BodyCut;
use crate::types::limits::SoftLimit;
use crate::types::passthrough::UnrecordedReason;
use crate::types::routing::FallbackAttempt;
use crate::types::{
    AgyQuotaResponse, CapturedTurn, CostBasis, GatewayError, GatewayStore, Provider, QuotaSnapshot,
    RejectionReason, TelemetrySink,
};
use async_trait::async_trait;
use body_memory::{BodyCuts, BodyMemory};
use dispatch::dispatch_event;
pub use labels::{
    BudgetRejectedLabels, FallbackLabels, QuotaLabels, RequestLabels, SoftLimitLabels, TierLabels,
    TokenLabels, TurnDimensionLabels, UnrecordedTunnelLabels,
};
use labels::{LabelLimiter, non_empty_label};
use prometheus_client::encoding::prometheus_text::encode;
use prometheus_client::metrics::counter::Counter;
use prometheus_client::metrics::family::Family;
use prometheus_client::metrics::gauge::Gauge;
use prometheus_client::metrics::histogram::Histogram;
use prometheus_client::registry::Registry;
use std::sync::Arc;
use std::sync::atomic::AtomicU64;
use std::time::Duration;
use tokio::sync::{Mutex, OwnedSemaphorePermit, mpsc};
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

const DEFAULT_TELEMETRY_CHANNEL_CAPACITY: usize = 1024;
/// An event, with its share of the memory for bodies.
type QueuedEvent = (TelemetryEvent, Option<OwnedSemaphorePermit>);
const DURATION_BUCKETS: [f64; 14] = [
    0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0, 10.0, 30.0, 60.0, 120.0,
];

#[derive(Debug)]
pub struct GatewayMetrics {
    registry: Registry,
    requests: Family<RequestLabels, Counter>,
    request_duration_seconds: Family<TurnDimensionLabels, Histogram>,
    tokens: Family<TokenLabels, Counter>,
    cost_usd: Family<TurnDimensionLabels, Counter<f64, AtomicU64>>,
    quota_used_ratio: Family<QuotaLabels, Gauge<f64, AtomicU64>>,
    quota_reset_timestamp_seconds: Family<QuotaLabels, Gauge<f64, AtomicU64>>,
    agy_quota_responses: Family<AgyQuotaResponse, Counter>,
    budget_rejected: Family<BudgetRejectedLabels, Counter>,
    ttft_seconds: Family<TurnDimensionLabels, Histogram>,
    unpriced_requests: Family<TurnDimensionLabels, Counter>,
    tier_rate_missing: Family<TierLabels, Counter>,
    soft_limit_exceeded: Family<SoftLimitLabels, Counter>,
    fallback_attempts: Family<FallbackLabels, Counter>,
    unrecorded_tunnels: Family<UnrecordedTunnelLabels, Counter>,
    body_cuts: BodyCuts,
    models: LabelLimiter,
    callers: LabelLimiter,
    tiers: LabelLimiter,
}

impl Default for GatewayMetrics {
    fn default() -> Self {
        Self::new()
    }
}

impl GatewayMetrics {
    #[must_use]
    pub fn new() -> Self {
        let mut registry = Registry::default();

        let requests = Family::<RequestLabels, Counter>::default();
        let request_duration_seconds =
            Family::<TurnDimensionLabels, Histogram>::new_with_constructor(|| {
                Histogram::new(DURATION_BUCKETS)
            });
        let tokens = Family::<TokenLabels, Counter>::default();
        let cost_usd = Family::<TurnDimensionLabels, Counter<f64, AtomicU64>>::default();
        let quota_used_ratio = Family::<QuotaLabels, Gauge<f64, AtomicU64>>::default();
        let quota_reset_timestamp_seconds = Family::<QuotaLabels, Gauge<f64, AtomicU64>>::default();
        let agy_quota_responses = Family::<AgyQuotaResponse, Counter>::default();
        let budget_rejected = Family::<BudgetRejectedLabels, Counter>::default();
        let ttft_seconds = Family::<TurnDimensionLabels, Histogram>::new_with_constructor(|| {
            Histogram::new(DURATION_BUCKETS)
        });
        let unpriced_requests = Family::<TurnDimensionLabels, Counter>::default();
        let tier_rate_missing = Family::<TierLabels, Counter>::default();
        let soft_limit_exceeded = Family::<SoftLimitLabels, Counter>::default();
        let fallback_attempts = Family::<FallbackLabels, Counter>::default();
        let unrecorded_tunnels = Family::<UnrecordedTunnelLabels, Counter>::default();

        registry.register(
            "gateway_llm_requests",
            "Total LLM requests routed through llm-gateway",
            requests.clone(),
        );
        registry.register(
            "gateway_llm_request_duration_seconds",
            "LLM request duration in seconds",
            request_duration_seconds.clone(),
        );
        registry.register(
            "gateway_llm_tokens",
            "Total LLM tokens by bounded token type",
            tokens.clone(),
        );
        registry.register(
            "gateway_llm_cost_usd",
            "Total LLM cost in USD",
            cost_usd.clone(),
        );
        registry.register(
            "gateway_subscription_quota_used_ratio",
            "Subscription quota used ratio (0.0 to 1.0)",
            quota_used_ratio.clone(),
        );
        registry.register(
            "gateway_subscription_quota_reset_timestamp_seconds",
            "Unix timestamp in seconds when the subscription quota window resets",
            quota_reset_timestamp_seconds.clone(),
        );
        registry.register(
            "gateway_antigravity_quota_responses",
            "Antigravity quota-related HTTP responses by RPC, status category and structure",
            agy_quota_responses.clone(),
        );
        registry.register(
            "gateway_budget_rejected",
            "Total requests rejected by budget or policy checks",
            budget_rejected.clone(),
        );
        registry.register(
            "gateway_llm_ttft_seconds",
            "Time from request to first streamed output in seconds",
            ttft_seconds.clone(),
        );
        registry.register(
            "gateway_llm_unpriced_requests",
            "Total LLM requests that should have a cost but could not be priced",
            unpriced_requests.clone(),
        );
        registry.register(
            "gateway_llm_tier_rate_missing",
            "Total LLM requests priced at the standard rate because their service tier has no multiplier",
            tier_rate_missing.clone(),
        );
        registry.register(
            "gateway_budget_soft_limit_exceeded",
            "Total requests admitted while a budget soft limit was exceeded",
            soft_limit_exceeded.clone(),
        );
        registry.register(
            "gateway_fallback_attempts",
            "Total fallback targets considered after a provider failed",
            fallback_attempts.clone(),
        );
        registry.register(
            "gateway_connect_unrecorded",
            "Total connections to subscription hosts passed on without being decrypted",
            unrecorded_tunnels.clone(),
        );
        let body_cuts = BodyCuts::register(&mut registry);

        Self {
            registry,
            requests,
            request_duration_seconds,
            tokens,
            cost_usd,
            quota_used_ratio,
            quota_reset_timestamp_seconds,
            agy_quota_responses,
            budget_rejected,
            ttft_seconds,
            unpriced_requests,
            tier_rate_missing,
            soft_limit_exceeded,
            fallback_attempts,
            unrecorded_tunnels,
            body_cuts,
            models: LabelLimiter::default(),
            callers: LabelLimiter::default(),
            tiers: LabelLimiter::default(),
        }
    }

    pub fn record_turn(&self, turn: &CapturedTurn) {
        let provider = turn.provider.as_str().to_owned();
        // A mistyped or invented model fails upstream, so only a successful one earns a label.
        let model = self.models.bound(&turn.model, turn.status_code < 400);
        let billing_mode = turn.billing_mode.as_str().to_owned();
        let caller = self.callers.bound(&turn.caller.caller, true);
        let status = turn.status_code.to_string();

        self.requests
            .get_or_create(&RequestLabels {
                provider: provider.clone(),
                model: model.clone(),
                billing_mode: billing_mode.clone(),
                caller: caller.clone(),
                status,
            })
            .inc();

        let dims = TurnDimensionLabels {
            provider: provider.clone(),
            model: model.clone(),
            billing_mode: billing_mode.clone(),
            caller: caller.clone(),
        };

        let duration_secs = (turn.duration_ms as f64) / 1000.0;
        self.request_duration_seconds
            .get_or_create(&dims)
            .observe(duration_secs);

        if let Some(ttft_ms) = turn.ttft_ms {
            self.ttft_seconds
                .get_or_create(&dims)
                .observe((ttft_ms as f64) / 1000.0);
        }
        if turn.effective_cost_basis() == CostBasis::Unknown {
            self.unpriced_requests.get_or_create(&dims).inc();
        }

        if turn.tier_rate_missing {
            let tier = turn.usage.service_tier.as_deref().unwrap_or_default();
            self.tier_rate_missing
                .get_or_create(&TierLabels {
                    provider,
                    model,
                    tier: self.tiers.bound(tier, true),
                })
                .inc();
        }

        self.record_token_count(&dims, "input", turn.usage.input_tokens);
        self.record_token_count(&dims, "cached_input", turn.usage.cached_input_tokens);
        self.record_token_count(&dims, "cache_read", turn.usage.cache_read_tokens);
        let cache_write = match turn.usage.cache_write_tokens {
            0 => turn.usage.cache_write_5m_tokens + turn.usage.cache_write_1h_tokens,
            tokens => tokens,
        };
        self.record_token_count(&dims, "cache_write", cache_write);
        self.record_token_count(&dims, "output", turn.usage.output_tokens);
        self.record_token_count(&dims, "reasoning", turn.usage.reasoning_tokens);

        let cost = turn.cost_usd().unwrap_or(0.0);
        if cost.is_finite() && cost > 0.0 {
            self.cost_usd.get_or_create(&dims).inc_by(cost);
        }
    }

    pub fn record_quota(&self, snapshot: &QuotaSnapshot) {
        let provider = snapshot.provider.as_str().to_owned();
        let host = non_empty_label(&snapshot.host);

        for window in &snapshot.windows {
            let labels = QuotaLabels {
                provider: provider.clone(),
                host: host.clone(),
                window_id: non_empty_label(&window.window_id),
            };
            let ratio = (window.used_percent / 100.0).clamp(0.0, 1.0);
            if ratio.is_finite() {
                self.quota_used_ratio.get_or_create(&labels).set(ratio);
            }
            if let Some(resets_at) = window.resets_at {
                self.quota_reset_timestamp_seconds
                    .get_or_create(&labels)
                    .set(resets_at.timestamp() as f64);
            }
        }
    }

    pub fn record_budget_rejected(
        &self,
        caller: &str,
        provider: Provider,
        reason: RejectionReason,
    ) {
        self.budget_rejected
            .get_or_create(&BudgetRejectedLabels {
                provider: provider.as_str().to_owned(),
                caller: self.callers.bound(caller, true),
                reason: reason.as_str().to_owned(),
            })
            .inc();
    }

    pub fn record_soft_limit_exceeded(&self, caller: &str, provider: Provider, limit: SoftLimit) {
        self.soft_limit_exceeded
            .get_or_create(&SoftLimitLabels {
                provider: provider.as_str().to_owned(),
                caller: self.callers.bound(caller, true),
                scope: limit.scope.as_str().to_owned(),
                period: limit.period.as_str().to_owned(),
            })
            .inc();
    }

    pub fn record_fallback_attempt(&self, attempt: FallbackAttempt) {
        self.fallback_attempts
            .get_or_create(&FallbackLabels {
                from_provider: attempt.from.as_str().to_owned(),
                to_provider: attempt.to.as_str().to_owned(),
                reason: attempt.reason.as_str().to_owned(),
                outcome: attempt.outcome.as_str().to_owned(),
            })
            .inc();
    }

    pub fn record_unrecorded_tunnel(&self, host: &str, reason: UnrecordedReason) {
        self.unrecorded_tunnels
            .get_or_create(&UnrecordedTunnelLabels::new(host, reason))
            .inc();
    }

    pub fn render_metrics(&self) -> Result<String, GatewayError> {
        let mut buffer = String::new();
        encode(&mut buffer, &self.registry).map_err(|err| {
            GatewayError::Internal(format!("failed to encode Prometheus metrics: {err}"))
        })?;
        Ok(buffer)
    }

    pub(crate) fn record_agy_quota_response(&self, response: AgyQuotaResponse) {
        self.agy_quota_responses.get_or_create(&response).inc();
    }

    fn record_token_count(&self, dims: &TurnDimensionLabels, token_type: &str, count: u64) {
        if count == 0 {
            return;
        }
        self.tokens
            .get_or_create(&TokenLabels {
                provider: dims.provider.clone(),
                model: dims.model.clone(),
                billing_mode: dims.billing_mode.clone(),
                caller: dims.caller.clone(),
                token_type: token_type.to_owned(),
            })
            .inc_by(count);
    }
}

#[derive(Debug, Clone)]
pub enum TelemetryEvent {
    Turn(Box<CapturedTurn>),
    Quota(QuotaSnapshot),
}

pub struct TelemetryPipeline {
    store: Arc<dyn GatewayStore>,
    archive: ArchiveClient,
    otlp: OtlpTraceExporter,
    metrics: Arc<GatewayMetrics>,
    sender: mpsc::Sender<QueuedEvent>,
    bodies: BodyMemory,
    /// Tells the worker to take no more events and to end with the last one.
    finishing: CancellationToken,
    worker: Mutex<Option<JoinHandle<()>>>,
}

impl std::fmt::Debug for TelemetryPipeline {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TelemetryPipeline")
            .field("archive_bucket", &self.archive.bucket())
            .field("otlp_enabled", &self.otlp.is_enabled())
            .finish_non_exhaustive()
    }
}

impl TelemetryPipeline {
    pub fn from_config(
        config: &GatewayConfig,
        store: Arc<dyn GatewayStore>,
    ) -> Result<Self, GatewayError> {
        let archive = ArchiveClient::from_config(config)?;
        let otlp = OtlpTraceExporter::from_config(config)?;
        Ok(Self::new(store, archive, otlp))
    }

    #[must_use]
    pub fn new(
        store: Arc<dyn GatewayStore>,
        archive: ArchiveClient,
        otlp: OtlpTraceExporter,
    ) -> Self {
        Self::with_capacity(store, archive, otlp, DEFAULT_TELEMETRY_CHANNEL_CAPACITY)
    }

    #[must_use]
    pub fn with_capacity(
        store: Arc<dyn GatewayStore>,
        archive: ArchiveClient,
        otlp: OtlpTraceExporter,
        capacity: usize,
    ) -> Self {
        let bounded_capacity = capacity.max(1);
        let (sender, mut receiver) = mpsc::channel::<QueuedEvent>(bounded_capacity);
        let metrics = Arc::new(GatewayMetrics::new());

        let worker_store = Arc::clone(&store);
        let worker_archive = archive.clone();
        let worker_otlp = otlp.clone();
        let finishing = CancellationToken::new();
        let finish = finishing.clone();
        let handle = tokio::spawn(async move {
            loop {
                tokio::select! {
                    event = receiver.recv() => {
                        let Some((event, _held)) = event else { break };
                        dispatch_event(&worker_store, &worker_archive, &worker_otlp, event).await;
                    }
                    () = finish.cancelled(), if !receiver.is_closed() => receiver.close(),
                }
            }
        });

        Self {
            store,
            archive,
            otlp,
            metrics,
            sender,
            bodies: BodyMemory::default(),
            finishing,
            worker: Mutex::new(Some(handle)),
        }
    }

    #[must_use]
    pub fn metrics(&self) -> &GatewayMetrics {
        &self.metrics
    }

    pub fn render_metrics(&self) -> Result<String, GatewayError> {
        self.metrics.render_metrics()
    }

    pub async fn process_event_now(&self, event: TelemetryEvent) {
        dispatch_event(&self.store, &self.archive, &self.otlp, event).await;
    }

    /// Write out what is queued and stop. Whatever takes longer than `limit` is lost.
    pub async fn finish(&self, limit: Duration) {
        self.finishing.cancel();
        let Some(mut worker) = self.worker.lock().await.take() else {
            return;
        };
        if tokio::time::timeout(limit, &mut worker).await.is_err() {
            tracing::error!("telemetry queue did not empty in time; dropping the rest");
            worker.abort();
        }
    }
}

#[async_trait]
impl TelemetrySink for TelemetryPipeline {
    async fn record_turn(&self, mut turn: CapturedTurn) {
        self.metrics.record_turn(&turn);
        let held = self.bodies.hold(&mut turn, &self.metrics.body_cuts).await;
        let event = TelemetryEvent::Turn(Box::new(turn));
        if let Err(err) = self.sender.try_send((event, held)) {
            tracing::warn!(error = %err, "telemetry queue full or closed; dropping turn event");
        }
    }

    async fn record_quota(&self, snapshot: QuotaSnapshot) {
        self.metrics.record_quota(&snapshot);
        if let Err(err) = self
            .sender
            .try_send((TelemetryEvent::Quota(snapshot), None))
        {
            tracing::warn!(error = %err, "telemetry queue full or closed; dropping quota event");
        }
    }

    fn record_agy_quota_response(&self, response: AgyQuotaResponse) {
        self.metrics.record_agy_quota_response(response);
    }

    async fn record_budget_rejected(
        &self,
        caller: &str,
        provider: Provider,
        reason: RejectionReason,
    ) {
        self.metrics
            .record_budget_rejected(caller, provider, reason);
    }

    fn record_soft_limit_exceeded(&self, caller: &str, provider: Provider, limit: SoftLimit) {
        self.metrics
            .record_soft_limit_exceeded(caller, provider, limit);
    }

    fn record_fallback_attempt(&self, attempt: FallbackAttempt) {
        self.metrics.record_fallback_attempt(attempt);
    }

    fn record_unrecorded_tunnel(&self, host: &str, reason: UnrecordedReason) {
        self.metrics.record_unrecorded_tunnel(host, reason);
    }

    fn record_body_cut(&self, reason: BodyCut) {
        self.metrics.body_cuts.count(reason);
    }
}

#[cfg(test)]
mod tests;
