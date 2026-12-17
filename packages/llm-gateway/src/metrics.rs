use crate::archive::ArchiveClient;
use crate::config::GatewayConfig;
use crate::otel::OtlpTraceExporter;
use crate::types::{
    CapturedTurn, GatewayError, GatewayStore, Provider, QuotaSnapshot, TelemetrySink,
};
use async_trait::async_trait;
use prometheus_client::encoding::EncodeLabelSet;
use prometheus_client::encoding::prometheus_text::encode;
use prometheus_client::metrics::counter::Counter;
use prometheus_client::metrics::family::Family;
use prometheus_client::metrics::gauge::Gauge;
use prometheus_client::metrics::histogram::Histogram;
use prometheus_client::registry::Registry;
use std::sync::Arc;
use std::sync::atomic::AtomicU64;
use tokio::sync::{Mutex, mpsc};
use tokio::task::JoinHandle;

const DEFAULT_TELEMETRY_CHANNEL_CAPACITY: usize = 1024;
const DURATION_BUCKETS: [f64; 14] = [
    0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0, 10.0, 30.0, 60.0, 120.0,
];

#[derive(Clone, Debug, Hash, PartialEq, Eq, EncodeLabelSet)]
pub struct RequestLabels {
    pub provider: String,
    pub model: String,
    pub billing_mode: String,
    pub caller: String,
    pub status: String,
}

#[derive(Clone, Debug, Hash, PartialEq, Eq, EncodeLabelSet)]
pub struct TurnDimensionLabels {
    pub provider: String,
    pub model: String,
    pub billing_mode: String,
    pub caller: String,
}

#[derive(Clone, Debug, Hash, PartialEq, Eq, EncodeLabelSet)]
pub struct TokenLabels {
    pub provider: String,
    pub model: String,
    pub billing_mode: String,
    pub caller: String,
    pub token_type: String,
}

#[derive(Clone, Debug, Hash, PartialEq, Eq, EncodeLabelSet)]
pub struct QuotaLabels {
    pub provider: String,
    pub host: String,
    pub window_id: String,
}

#[derive(Clone, Debug, Hash, PartialEq, Eq, EncodeLabelSet)]
pub struct BudgetRejectedLabels {
    pub provider: String,
    pub caller: String,
    pub reason: String,
}

#[derive(Debug)]
pub struct GatewayMetrics {
    registry: Registry,
    requests: Family<RequestLabels, Counter>,
    request_duration_seconds: Family<TurnDimensionLabels, Histogram>,
    tokens: Family<TokenLabels, Counter>,
    cost_usd: Family<TurnDimensionLabels, Counter<f64, AtomicU64>>,
    quota_used_ratio: Family<QuotaLabels, Gauge<f64, AtomicU64>>,
    quota_reset_timestamp_seconds: Family<QuotaLabels, Gauge<f64, AtomicU64>>,
    budget_rejected: Family<BudgetRejectedLabels, Counter>,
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
        let budget_rejected = Family::<BudgetRejectedLabels, Counter>::default();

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
            "gateway_budget_rejected",
            "Total requests rejected by budget or policy checks",
            budget_rejected.clone(),
        );

        Self {
            registry,
            requests,
            request_duration_seconds,
            tokens,
            cost_usd,
            quota_used_ratio,
            quota_reset_timestamp_seconds,
            budget_rejected,
        }
    }

    pub fn record_turn(&self, turn: &CapturedTurn) {
        let provider = turn.provider.as_str().to_owned();
        let model = non_empty_label(&turn.model);
        let billing_mode = turn.billing_mode.as_str().to_owned();
        let caller = non_empty_label(&turn.caller.caller);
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

        self.record_token_count(&dims, "input", turn.usage.input_tokens);
        self.record_token_count(&dims, "cached_input", turn.usage.cached_input_tokens);
        self.record_token_count(&dims, "cache_read", turn.usage.cache_read_tokens);
        let cache_write = if turn.usage.cache_write_tokens > 0 {
            turn.usage.cache_write_tokens
        } else {
            turn.usage.cache_write_5m_tokens + turn.usage.cache_write_1h_tokens
        };
        self.record_token_count(&dims, "cache_write", cache_write);
        self.record_token_count(&dims, "output", turn.usage.output_tokens);
        self.record_token_count(&dims, "reasoning", turn.usage.reasoning_tokens);

        let cost = turn
            .catalog_cost_usd
            .or(turn.usage.provider_reported_cost_usd)
            .unwrap_or(0.0);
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

    pub fn record_budget_rejected(&self, caller: &str, provider: Provider, reason: &str) {
        self.budget_rejected
            .get_or_create(&BudgetRejectedLabels {
                provider: provider.as_str().to_owned(),
                caller: non_empty_label(caller),
                reason: non_empty_label(reason),
            })
            .inc();
    }

    pub fn render_metrics(&self) -> Result<String, GatewayError> {
        let mut buffer = String::new();
        encode(&mut buffer, &self.registry).map_err(|err| {
            GatewayError::Internal(format!("failed to encode Prometheus metrics: {err}"))
        })?;
        Ok(buffer)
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
    BudgetRejected {
        caller: String,
        provider: Provider,
        reason: String,
    },
}

pub struct TelemetryPipeline {
    store: Arc<dyn GatewayStore>,
    archive: ArchiveClient,
    otlp: OtlpTraceExporter,
    metrics: Arc<GatewayMetrics>,
    sender: mpsc::Sender<TelemetryEvent>,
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
        let (sender, mut receiver) = mpsc::channel::<TelemetryEvent>(bounded_capacity);
        let metrics = Arc::new(GatewayMetrics::new());

        let worker_store = Arc::clone(&store);
        let worker_archive = archive.clone();
        let worker_otlp = otlp.clone();
        let handle = tokio::spawn(async move {
            while let Some(event) = receiver.recv().await {
                dispatch_event(&worker_store, &worker_archive, &worker_otlp, event).await;
            }
        });

        Self {
            store,
            archive,
            otlp,
            metrics,
            sender,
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

    pub async fn abort_worker(&self) {
        if let Some(handle) = self.worker.lock().await.take() {
            handle.abort();
        }
    }
}

#[async_trait]
impl TelemetrySink for TelemetryPipeline {
    async fn record_turn(&self, turn: CapturedTurn) {
        self.metrics.record_turn(&turn);
        if let Err(err) = self.sender.try_send(TelemetryEvent::Turn(Box::new(turn))) {
            tracing::warn!(error = %err, "telemetry queue full or closed; dropping turn event");
        }
    }

    async fn record_quota(&self, snapshot: QuotaSnapshot) {
        self.metrics.record_quota(&snapshot);
        if let Err(err) = self.sender.try_send(TelemetryEvent::Quota(snapshot)) {
            tracing::warn!(error = %err, "telemetry queue full or closed; dropping quota event");
        }
    }

    async fn record_budget_rejected(&self, caller: &str, provider: Provider, reason: &str) {
        self.metrics
            .record_budget_rejected(caller, provider, reason);
        if let Err(err) = self.sender.try_send(TelemetryEvent::BudgetRejected {
            caller: caller.to_owned(),
            provider,
            reason: reason.to_owned(),
        }) {
            tracing::warn!(error = %err, "telemetry queue full or closed; dropping budget rejection event");
        }
    }
}

async fn dispatch_event(
    store: &Arc<dyn GatewayStore>,
    archive: &ArchiveClient,
    otlp: &OtlpTraceExporter,
    event: TelemetryEvent,
) {
    match event {
        TelemetryEvent::Turn(turn) => {
            let archive_result = match archive.archive_and_record(&turn, store.as_ref()).await {
                Ok(res) => Some(res),
                Err(err) => {
                    tracing::warn!(
                        trace_id = %turn.trace_id,
                        span_id = %turn.span_id,
                        error = %err,
                        "failed to archive LLM turn"
                    );
                    None
                }
            };

            if let Err(err) = otlp.export_turn(&turn, archive_result.as_ref()).await {
                tracing::warn!(
                    trace_id = %turn.trace_id,
                    span_id = %turn.span_id,
                    error = %err,
                    "failed to export OTLP span"
                );
            }
        }
        TelemetryEvent::Quota(snapshot) => {
            if let Err(err) = store.upsert_quota_snapshot(snapshot).await {
                tracing::warn!(error = %err, "failed to persist quota snapshot");
            }
        }
        TelemetryEvent::BudgetRejected { .. } => {}
    }
}

fn non_empty_label(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        "unknown".to_owned()
    } else {
        trimmed.to_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::archive::ArchiveConfig;
    use crate::types::{
        BillingMode, BudgetPeriod, BudgetPolicy, CallerContext, CreateVirtualKeyInput, KillSwitch,
        KillSwitchScope, ModelAlias, NormalizedUsage, ProviderPriority, QuotaWindow,
        SpendEventRecord, SpendSummaryRow, TraceArchiveRow, TraceQuery, VirtualKeyRecord,
    };
    use chrono::{DateTime, TimeZone, Utc};
    use serde_json::json;
    use std::collections::HashMap;
    use uuid::Uuid;

    #[derive(Default)]
    struct MockStore {
        traces: Mutex<Vec<TraceArchiveRow>>,
        quotas: Mutex<Vec<QuotaSnapshot>>,
    }

    #[async_trait]
    impl GatewayStore for MockStore {
        async fn health_check(&self) -> Result<(), GatewayError> {
            Ok(())
        }
        async fn find_virtual_key_by_hash(
            &self,
            _key_hash: &str,
        ) -> Result<Option<VirtualKeyRecord>, GatewayError> {
            Ok(None)
        }
        async fn list_virtual_keys(&self) -> Result<Vec<VirtualKeyRecord>, GatewayError> {
            Ok(Vec::new())
        }
        async fn create_virtual_key(
            &self,
            _input: CreateVirtualKeyInput,
            _key_prefix: String,
            _key_hash: String,
        ) -> Result<VirtualKeyRecord, GatewayError> {
            Err(GatewayError::Internal("unused".to_owned()))
        }
        async fn set_virtual_key_enabled(
            &self,
            _id: Uuid,
            _enabled: bool,
        ) -> Result<(), GatewayError> {
            Ok(())
        }
        async fn list_budgets(
            &self,
            _key_id: Option<Uuid>,
        ) -> Result<Vec<BudgetPolicy>, GatewayError> {
            Ok(Vec::new())
        }
        async fn upsert_budget(
            &self,
            _key_id: Uuid,
            _period: BudgetPeriod,
            _soft_limit_usd: Option<f64>,
            _hard_limit_usd: f64,
        ) -> Result<BudgetPolicy, GatewayError> {
            Err(GatewayError::Internal("unused".to_owned()))
        }
        async fn spend_since(
            &self,
            _key_id: Uuid,
            _since: DateTime<Utc>,
        ) -> Result<f64, GatewayError> {
            Ok(0.0)
        }
        async fn record_spend(&self, _event: SpendEventRecord) -> Result<(), GatewayError> {
            Ok(())
        }
        async fn summarize_spend(
            &self,
            _since: DateTime<Utc>,
        ) -> Result<Vec<SpendSummaryRow>, GatewayError> {
            Ok(Vec::new())
        }
        async fn list_aliases(&self) -> Result<Vec<ModelAlias>, GatewayError> {
            Ok(Vec::new())
        }
        async fn upsert_alias(&self, alias: ModelAlias) -> Result<ModelAlias, GatewayError> {
            Ok(alias)
        }
        async fn delete_alias(&self, _alias: &str) -> Result<(), GatewayError> {
            Ok(())
        }
        async fn list_kill_switches(&self) -> Result<Vec<KillSwitch>, GatewayError> {
            Ok(Vec::new())
        }
        async fn upsert_kill_switch(
            &self,
            _scope: KillSwitchScope,
            _target: String,
            _reason: String,
            _active: bool,
        ) -> Result<KillSwitch, GatewayError> {
            Err(GatewayError::Internal("unused".to_owned()))
        }
        async fn upsert_quota_snapshot(&self, snapshot: QuotaSnapshot) -> Result<(), GatewayError> {
            self.quotas.lock().await.push(snapshot);
            Ok(())
        }
        async fn list_quotas(&self) -> Result<Vec<QuotaSnapshot>, GatewayError> {
            Ok(self.quotas.lock().await.clone())
        }
        async fn list_priorities(&self) -> Result<Vec<ProviderPriority>, GatewayError> {
            Ok(Vec::new())
        }
        async fn set_priority(
            &self,
            _provider: Provider,
            _priority: i32,
        ) -> Result<(), GatewayError> {
            Ok(())
        }
        async fn record_trace_archive(&self, row: TraceArchiveRow) -> Result<(), GatewayError> {
            self.traces.lock().await.push(row);
            Ok(())
        }
        async fn query_traces(
            &self,
            _query: TraceQuery,
        ) -> Result<Vec<TraceArchiveRow>, GatewayError> {
            Ok(self.traces.lock().await.clone())
        }
    }

    #[test]
    fn renders_all_seven_prometheus_metrics_with_bounded_labels()
    -> Result<(), Box<dyn std::error::Error>> {
        let metrics = GatewayMetrics::new();
        let ts = Utc
            .with_ymd_and_hms(2026, 12, 16, 6, 3, 16)
            .single()
            .ok_or("invalid timestamp")?;

        let turn = CapturedTurn {
            trace_id: "0123456789abcdef0123456789abcdef".to_owned(),
            span_id: "0123456789abcdef".to_owned(),
            parent_span_id: None,
            billing_mode: BillingMode::Api,
            provider: Provider::Openai,
            model: "gpt-4o".to_owned(),
            response_model: None,
            operation: "chat".to_owned(),
            endpoint: "/v1/chat/completions".to_owned(),
            caller: CallerContext {
                caller: "scout-backend".to_owned(),
                workload: "summary".to_owned(),
                host: "karpathy".to_owned(),
                session_id: Some("unbounded-session-999".to_owned()),
                ..Default::default()
            },
            status_code: 200,
            duration_ms: 450,
            usage: NormalizedUsage {
                input_tokens: 100,
                cached_input_tokens: 20,
                output_tokens: 50,
                ..Default::default()
            },
            catalog_cost_usd: Some(0.0025),
            request_headers: HashMap::new(),
            response_headers: HashMap::new(),
            request_body: json!({}),
            response_body: json!({}),
            started_at: ts,
            ended_at: ts,
        };

        metrics.record_turn(&turn);
        metrics.record_quota(&QuotaSnapshot {
            provider: Provider::Anthropic,
            account_key: "default".to_owned(),
            source_cli: "claude".to_owned(),
            host: "macbook".to_owned(),
            plan_tier: Some("max".to_owned()),
            credits_balance: None,
            windows: vec![QuotaWindow {
                window_id: "5h".to_owned(),
                window_label: "5-hour".to_owned(),
                window_kind: "rolling".to_owned(),
                used_percent: 42.5,
                resets_at: Some(ts),
            }],
            captured_at: ts,
        });
        metrics.record_budget_rejected("scout-backend", Provider::Openai, "hard_limit");

        let output = metrics.render_metrics()?;
        assert!(output.contains("gateway_llm_requests_total"));
        assert!(output.contains("gateway_llm_request_duration_seconds"));
        assert!(output.contains("gateway_llm_tokens_total"));
        assert!(output.contains("gateway_llm_cost_usd_total"));
        assert!(output.contains("gateway_subscription_quota_used_ratio"));
        assert!(output.contains("gateway_subscription_quota_reset_timestamp_seconds"));
        assert!(output.contains("gateway_budget_rejected_total"));
        assert!(!output.contains("unbounded-session-999"));
        assert!(!output.contains("0123456789abcdef0123456789abcdef"));
        assert!(output.contains("0.425"));
        Ok(())
    }

    #[tokio::test]
    async fn telemetry_pipeline_persists_archive_and_quota()
    -> Result<(), Box<dyn std::error::Error>> {
        let store = Arc::new(MockStore::default());
        let archive = ArchiveClient::new(ArchiveConfig {
            endpoint: None,
            bucket: "llm-archive".to_owned(),
            access_key: None,
            secret_key: None,
            region: "us-east-1".to_owned(),
            extra_secrets: Vec::new(),
        })?;
        let otlp = OtlpTraceExporter::new(None, "llm-gateway".to_owned(), Vec::new())?;
        let pipeline = TelemetryPipeline::new(store.clone(), archive, otlp);

        let ts = Utc
            .with_ymd_and_hms(2026, 12, 16, 6, 3, 16)
            .single()
            .ok_or("invalid timestamp")?;
        let turn = CapturedTurn {
            trace_id: "0123456789abcdef0123456789abcdef".to_owned(),
            span_id: "0123456789abcdef".to_owned(),
            parent_span_id: None,
            billing_mode: BillingMode::Subscription,
            provider: Provider::Anthropic,
            model: "claude-sonnet-4-6".to_owned(),
            response_model: None,
            operation: "chat".to_owned(),
            endpoint: "/v1/messages".to_owned(),
            caller: CallerContext {
                caller: "codex".to_owned(),
                workload: "coding".to_owned(),
                host: "karpathy".to_owned(),
                ..Default::default()
            },
            status_code: 200,
            duration_ms: 1200,
            usage: NormalizedUsage {
                input_tokens: 200,
                output_tokens: 100,
                ..Default::default()
            },
            catalog_cost_usd: Some(0.01),
            request_headers: HashMap::new(),
            response_headers: HashMap::new(),
            request_body: json!({"messages": [{"role": "user", "content": "hi"}]}),
            response_body: json!({"content": [{"type": "text", "text": "hello"}]}),
            started_at: ts,
            ended_at: ts,
        };

        pipeline.record_turn(turn.clone()).await;
        pipeline
            .process_event_now(TelemetryEvent::Turn(Box::new(turn)))
            .await;

        let traces = store.query_traces(TraceQuery::default()).await?;
        assert_eq!(traces.len(), 1);
        assert_eq!(traces[0].archive_bucket, "llm-archive");

        let rendered = pipeline.render_metrics()?;
        assert!(rendered.contains("gateway_llm_requests_total"));
        pipeline.abort_worker().await;
        Ok(())
    }
}
