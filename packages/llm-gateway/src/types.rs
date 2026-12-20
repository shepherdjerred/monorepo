pub use crate::agy_quota::{AgyQuotaResponse, AgyQuotaRpc, AgyQuotaShape, AgyQuotaStatus};
use crate::db_usage::{SessionUsageQuery, SessionUsageSummary};
pub use crate::pricing::{CostBasis, DailySpendRow, SpendSummaryRow};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use thiserror::Error;
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Openai,
    Anthropic,
    Google,
    Groq,
    Xai,
    Meta,
    Moonshot,
}

impl Provider {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Openai => "openai",
            Self::Anthropic => "anthropic",
            Self::Google => "google",
            Self::Groq => "groq",
            Self::Xai => "xai",
            Self::Meta => "meta",
            Self::Moonshot => "moonshot",
        }
    }

    pub fn parse(raw: &str) -> Result<Self, GatewayError> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "openai" | "codex" => Ok(Self::Openai),
            "anthropic" | "claude" | "claude-code" => Ok(Self::Anthropic),
            "google" | "gemini" | "antigravity" | "agy" => Ok(Self::Google),
            "groq" => Ok(Self::Groq),
            "xai" | "x.ai" | "grok" => Ok(Self::Xai),
            "meta" | "muse" => Ok(Self::Meta),
            "moonshot" | "kimi" => Ok(Self::Moonshot),
            other => Err(GatewayError::BadRequest(format!(
                "unknown provider: {other}"
            ))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BillingMode {
    Api,
    Subscription,
}

impl BillingMode {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Api => "api",
            Self::Subscription => "subscription",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LlmSubject {
    pub kind: String,
    pub id: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CallerContext {
    pub virtual_key_id: Option<Uuid>,
    pub caller: String,
    pub workload: String,
    pub host: String,
    pub session_id: Option<String>,
    pub launch_id: Option<String>,
    pub hc_terminal: Option<String>,
    pub agent_key: Option<String>,
    pub trace_id: Option<String>,
    pub parent_span_id: Option<String>,
    pub subject: Option<LlmSubject>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct NormalizedUsage {
    pub input_tokens: u64,
    pub cached_input_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_write_tokens: u64,
    pub cache_write_5m_tokens: u64,
    pub cache_write_1h_tokens: u64,
    pub output_tokens: u64,
    pub reasoning_tokens: u64,
    pub total_tokens: u64,
    pub service_tier: Option<String>,
    pub web_search_requests: u64,
    pub provider_reported_cost_usd: Option<f64>,
    /// Audio input tokens (a subset of `input_tokens`), billed at the audio input rate.
    #[serde(default)]
    pub audio_input_tokens: u64,
    /// Cached audio input tokens (a subset of both `audio_input_tokens` and `cached_input_tokens`).
    #[serde(default)]
    pub cached_audio_input_tokens: u64,
    /// Audio output tokens (a subset of `output_tokens`), billed at the audio output rate.
    #[serde(default)]
    pub audio_output_tokens: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct QuotaWindow {
    pub window_id: String,
    pub window_label: String,
    pub window_kind: String,
    pub used_percent: f64,
    pub resets_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct QuotaSnapshot {
    pub provider: Provider,
    pub account_key: String,
    pub source_cli: String,
    pub host: String,
    pub plan_tier: Option<String>,
    pub credits_balance: Option<String>,
    pub windows: Vec<QuotaWindow>,
    pub captured_at: DateTime<Utc>,
}

/// `source_cli` for a `grok usage --json` reading. A `cli-chat-proxy` settings
/// snapshot is not the live plan while one of these is at least as new.
pub const GROK_USAGE_SOURCE_CLI: &str = "grok-usage";

/// Whether `incoming` should replace the plan recorded on `current`.
/// A usage reading wins ties and stays while it is newer than settings.
#[must_use]
pub fn prefer_incoming_quota_plan(
    current_source: &str,
    current_at: DateTime<Utc>,
    incoming_source: &str,
    incoming_at: DateTime<Utc>,
) -> bool {
    let incoming_usage = incoming_source == GROK_USAGE_SOURCE_CLI;
    let current_usage = current_source == GROK_USAGE_SOURCE_CLI;
    if incoming_usage && incoming_at >= current_at {
        return true;
    }
    if current_usage && current_at >= incoming_at {
        return false;
    }
    incoming_at > current_at
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CapturedTurn {
    pub trace_id: String,
    pub span_id: String,
    pub parent_span_id: Option<String>,
    pub billing_mode: BillingMode,
    pub provider: Provider,
    pub model: String,
    pub response_model: Option<String>,
    pub operation: String,
    pub endpoint: String,
    pub caller: CallerContext,
    pub status_code: u16,
    pub duration_ms: u64,
    pub usage: NormalizedUsage,
    pub catalog_cost_usd: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_basis: Option<CostBasis>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_basis_model: Option<String>,
    pub request_headers: HashMap<String, String>,
    pub response_headers: HashMap<String, String>,
    pub request_body: serde_json::Value,
    pub response_body: serde_json::Value,
    pub started_at: DateTime<Utc>,
    pub ended_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VirtualKeyRecord {
    pub id: Uuid,
    pub name: String,
    pub key_prefix: String,
    pub key_hash: String,
    pub workload: String,
    pub owner: String,
    pub allowed_providers: Vec<String>,
    pub allowed_models: Vec<String>,
    pub rpm_limit: Option<i32>,
    pub tpm_limit: Option<i32>,
    pub enabled: bool,
    pub created_at: DateTime<Utc>,
    pub revoked_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BudgetPeriod {
    Daily,
    Weekly,
    Monthly,
}

impl BudgetPeriod {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Daily => "daily",
            Self::Weekly => "weekly",
            Self::Monthly => "monthly",
        }
    }

    pub fn parse(raw: &str) -> Result<Self, GatewayError> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "daily" => Ok(Self::Daily),
            "weekly" => Ok(Self::Weekly),
            "monthly" => Ok(Self::Monthly),
            other => Err(GatewayError::BadRequest(format!(
                "invalid budget period: {other}"
            ))),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BudgetPolicy {
    pub id: Uuid,
    pub virtual_key_id: Uuid,
    pub period: BudgetPeriod,
    pub soft_limit_usd: Option<f64>,
    pub hard_limit_usd: f64,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpendEventRecord {
    pub id: Uuid,
    pub virtual_key_id: Option<Uuid>,
    pub caller: String,
    pub host: String,
    pub billing_mode: BillingMode,
    pub provider: Provider,
    pub model: String,
    pub usage: NormalizedUsage,
    pub cost_usd: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_basis: Option<CostBasis>,
    pub status_code: u16,
    pub duration_ms: u64,
    pub created_at: DateTime<Utc>,
    pub launch_id: Option<String>,
    pub hc_terminal: Option<String>,
    pub agent_key: Option<String>,
    pub session_id: Option<String>,
    pub trace_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelAlias {
    pub alias: String,
    pub target_provider: Provider,
    pub target_model: String,
    pub fallback_provider: Option<Provider>,
    pub fallback_model: Option<String>,
    pub enabled: bool,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum KillSwitchScope {
    Global,
    Provider,
    Model,
    VirtualKey,
}

impl KillSwitchScope {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Global => "global",
            Self::Provider => "provider",
            Self::Model => "model",
            Self::VirtualKey => "virtual_key",
        }
    }

    pub fn parse(raw: &str) -> Result<Self, GatewayError> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "global" => Ok(Self::Global),
            "provider" => Ok(Self::Provider),
            "model" => Ok(Self::Model),
            "virtual_key" => Ok(Self::VirtualKey),
            other => Err(GatewayError::BadRequest(format!(
                "invalid kill switch scope: {other}"
            ))),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KillSwitch {
    pub id: Uuid,
    pub scope: KillSwitchScope,
    pub target: String,
    pub reason: String,
    pub active: bool,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProviderPriority {
    pub provider: Provider,
    pub priority: i32,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TraceArchiveRow {
    pub trace_id: String,
    pub span_id: String,
    pub parent_span_id: Option<String>,
    pub billing_mode: BillingMode,
    pub provider: Provider,
    pub model: String,
    pub caller: String,
    pub host: String,
    pub session_id: Option<String>,
    pub launch_id: Option<String>,
    pub hc_terminal: Option<String>,
    pub agent_key: Option<String>,
    pub subject_kind: Option<String>,
    pub subject_id: Option<String>,
    pub archive_bucket: String,
    pub archive_key: String,
    pub sha256: String,
    pub compressed_bytes: i64,
    pub uncompressed_bytes: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cost_usd: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_basis: Option<CostBasis>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_basis_model: Option<String>,
    pub status_code: i32,
    pub started_at: DateTime<Utc>,
}

#[derive(Debug, Error)]
pub enum GatewayError {
    #[error("configuration error: {0}")]
    Config(String),
    #[error("bad request: {0}")]
    BadRequest(String),
    #[error("unauthorized: {0}")]
    Unauthorized(String),
    #[error("forbidden: {0}")]
    Forbidden(String),
    #[error("not found: {0}")]
    NotFound(String),
    #[error("budget exceeded: {0}")]
    BudgetExceeded(String),
    #[error("rate limited: {0}")]
    RateLimited(String),
    #[error("kill switch active: {0}")]
    KillSwitched(String),
    #[error("upstream error: {0}")]
    Upstream(String),
    #[error("storage error: {0}")]
    Storage(String),
    #[error("tls error: {0}")]
    Tls(String),
    #[error("internal error: {0}")]
    Internal(String),
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TraceQuery {
    pub limit: Option<i64>,
    pub provider: Option<Provider>,
    pub billing_mode: Option<BillingMode>,
    pub caller: Option<String>,
    pub session_id: Option<String>,
    pub launch_id: Option<String>,
    pub agent_key: Option<String>,
    pub host: Option<String>,
    pub since: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateVirtualKeyInput {
    pub name: String,
    pub workload: String,
    pub owner: String,
    pub allowed_providers: Vec<String>,
    pub allowed_models: Vec<String>,
    pub rpm_limit: Option<i32>,
    pub tpm_limit: Option<i32>,
}

/// Counts returned by [`GatewayStore::import_legacy_traces`].
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TraceImportOutcome {
    /// Rows whose `(trace_id, span_id)` was not yet indexed.
    pub inserted_traces: u64,
    /// Identities already present and left untouched, under the legacy response field name.
    pub updated_traces: u64,
    /// Spend events written for newly inserted rows.
    pub inserted_spend_events: u64,
}

#[async_trait]
pub trait GatewayStore: Send + Sync {
    async fn health_check(&self) -> Result<(), GatewayError>;
    async fn find_virtual_key_by_hash(
        &self,
        key_hash: &str,
    ) -> Result<Option<VirtualKeyRecord>, GatewayError>;
    async fn list_virtual_keys(&self) -> Result<Vec<VirtualKeyRecord>, GatewayError>;
    async fn create_virtual_key(
        &self,
        input: CreateVirtualKeyInput,
        key_prefix: String,
        key_hash: String,
    ) -> Result<VirtualKeyRecord, GatewayError>;
    async fn set_virtual_key_enabled(&self, id: Uuid, enabled: bool) -> Result<(), GatewayError>;
    async fn list_budgets(&self, key_id: Option<Uuid>) -> Result<Vec<BudgetPolicy>, GatewayError>;
    async fn upsert_budget(
        &self,
        key_id: Uuid,
        period: BudgetPeriod,
        soft_limit_usd: Option<f64>,
        hard_limit_usd: f64,
    ) -> Result<BudgetPolicy, GatewayError>;
    async fn spend_since(&self, key_id: Uuid, since: DateTime<Utc>) -> Result<f64, GatewayError>;
    async fn record_spend(&self, event: SpendEventRecord) -> Result<(), GatewayError>;
    async fn summarize_spend(
        &self,
        since: DateTime<Utc>,
    ) -> Result<Vec<SpendSummaryRow>, GatewayError>;
    async fn summarize_session_usage(
        &self,
        query: SessionUsageQuery,
    ) -> Result<Vec<SessionUsageSummary>, GatewayError>;
    async fn list_aliases(&self) -> Result<Vec<ModelAlias>, GatewayError>;
    async fn upsert_alias(&self, alias: ModelAlias) -> Result<ModelAlias, GatewayError>;
    async fn delete_alias(&self, alias: &str) -> Result<(), GatewayError>;
    async fn list_kill_switches(&self) -> Result<Vec<KillSwitch>, GatewayError>;
    async fn upsert_kill_switch(
        &self,
        scope: KillSwitchScope,
        target: String,
        reason: String,
        active: bool,
    ) -> Result<KillSwitch, GatewayError>;
    async fn upsert_quota_snapshot(&self, snapshot: QuotaSnapshot) -> Result<(), GatewayError>;
    async fn list_quotas(&self) -> Result<Vec<QuotaSnapshot>, GatewayError>;
    async fn list_priorities(&self) -> Result<Vec<ProviderPriority>, GatewayError>;
    async fn set_priority(&self, provider: Provider, priority: i32) -> Result<(), GatewayError>;
    async fn record_trace_archive(&self, row: TraceArchiveRow) -> Result<(), GatewayError>;
    async fn query_traces(&self, query: TraceQuery) -> Result<Vec<TraceArchiveRow>, GatewayError>;
}

/// Spend reporting and legacy import for the admin API, kept apart from [`GatewayStore`] so
/// request-path test doubles need not implement it.
#[async_trait]
pub trait SpendLedger: Send + Sync {
    /// Roll `spend_events` in `[since, until)` up by UTC day, provider, and billing mode.
    async fn daily_spend(
        &self,
        since: DateTime<Utc>,
        until: DateTime<Utc>,
    ) -> Result<Vec<DailySpendRow>, GatewayError>;
    /// Insert legacy archive index rows and their spend events for new `(trace_id, span_id)`
    /// identities. Existing traces and spend events are preserved on replay.
    async fn import_legacy_traces(
        &self,
        rows: Vec<(TraceArchiveRow, SpendEventRecord)>,
    ) -> Result<TraceImportOutcome, GatewayError>;
}

#[async_trait]
pub trait TelemetrySink: Send + Sync {
    async fn record_turn(&self, turn: CapturedTurn);
    async fn record_quota(&self, snapshot: QuotaSnapshot);
    fn record_agy_quota_response(&self, _response: AgyQuotaResponse) {}
    async fn record_budget_rejected(&self, caller: &str, provider: Provider, reason: &str);
}
