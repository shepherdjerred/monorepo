use crate::db_usage::{SessionUsageQuery, SessionUsageSummary};
pub use crate::parsers::agy_quota::{AgyQuotaResponse, AgyQuotaRpc, AgyQuotaShape, AgyQuotaStatus};
pub use crate::pricing::{CostBasis, DailySpendRow, SpendSummaryRow};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use thiserror::Error;
use uuid::Uuid;

pub mod admin;
mod alias;
pub mod body_cut;
pub mod limits;
pub mod passthrough;
mod recorded_provider;
mod rejection;
pub mod routing;
mod store;
mod trace_query;
pub(crate) mod turn_filter;
pub use alias::{
    FallbackTarget, KeepSaved, ModelAlias, RETRYABLE_STATUSES, RouteTarget, default_retry_statuses,
};
pub use recorded_provider::{RecordedProvider, RetiredProvider};
pub use rejection::{PolicyRejection, RejectionReason};
pub use store::{GatewayStore, SpendLedger, TelemetrySink};
pub use trace_query::{TraceCursor, TraceQuery};
pub use turn_filter::TurnFilter;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Openai,
    Anthropic,
    Google,
    Groq,
    Xai,
    Meta,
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
    /// Seconds of audio transcribed. `None` when neither the response nor the upload states it.
    #[serde(default)]
    pub audio_duration_seconds: Option<f64>,
    /// Characters of text submitted for speech synthesis.
    #[serde(default)]
    pub input_chars: u64,
    /// Images generated.
    #[serde(default)]
    pub image_count: u64,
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
    pub provider: RecordedProvider,
    pub account_key: String,
    pub source_cli: String,
    pub host: String,
    pub plan_tier: Option<String>,
    pub credits_balance: Option<String>,
    pub windows: Vec<QuotaWindow>,
    pub captured_at: DateTime<Utc>,
}

impl QuotaSnapshot {
    pub(crate) fn parse_update(body: serde_json::Value) -> Result<Self, GatewayError> {
        let snapshot: Self = serde_json::from_value(body)
            .map_err(|err| GatewayError::BadRequest(format!("quota snapshot is invalid: {err}")))?;
        if let RecordedProvider::Retired(_) = snapshot.provider {
            return Err(GatewayError::BadRequest(format!(
                "quota updates are disabled for retired provider '{}'",
                snapshot.provider.as_str()
            )));
        }
        Ok(snapshot)
    }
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
    /// Time from the request to the first streamed output. `None` for a response sent whole.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ttft_ms: Option<u64>,
    pub catalog_cost_usd: Option<f64>,
    /// Catalog cost before a complimentary service tier's discount.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gross_catalog_cost_usd: Option<f64>,
    #[serde(default)]
    pub complimentary_discount_usd: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_basis: Option<CostBasis>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_basis_model: Option<String>,
    /// Targets passed over before the one that answered.
    #[serde(default)]
    pub fallback_count: u16,
    /// The price ignores a service tier the catalog has no multiplier for.
    #[serde(skip)]
    pub tier_rate_missing: bool,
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
    #[serde(default, skip_serializing)]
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
    #[serde(default)]
    pub expires_at: Option<DateTime<Utc>>,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub tags: Vec<String>,
    /// To the minute.
    #[serde(default)]
    pub last_used_at: Option<DateTime<Utc>>,
    #[serde(default)]
    pub rotated_at: Option<DateTime<Utc>>,
    #[serde(default, skip_serializing)]
    pub previous_key_hash: Option<String>,
    /// Until when the secret replaced by the last rotation still works.
    #[serde(default)]
    pub previous_key_expires_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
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
    pub provider: RecordedProvider,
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
    #[serde(flatten)]
    pub details: SpendEventDetails,
}

/// Spend event fields that only a proxied turn knows.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SpendEventDetails {
    pub response_model: Option<String>,
    pub ttft_ms: Option<u64>,
    /// The model whose rate priced the turn, when it is not the event's own model.
    pub cost_basis_model: Option<String>,
    /// Catalog cost before a complimentary service tier's discount.
    pub gross_catalog_cost_usd: Option<f64>,
    pub complimentary_discount_usd: f64,
    /// Targets passed over before the one that answered.
    pub fallback_count: u16,
    /// With the trace ID, names the turn's archive.
    pub span_id: Option<String>,
    /// What the turn may have cost. Budgets count it while the real cost is unknown.
    pub estimated_cost_usd: Option<f64>,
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
    pub provider: RecordedProvider,
    pub priority: i32,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TraceArchiveRow {
    pub trace_id: String,
    pub span_id: String,
    pub parent_span_id: Option<String>,
    pub billing_mode: BillingMode,
    pub provider: RecordedProvider,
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
    #[error("request too large: {0}")]
    TooLarge(String),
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
    /// Worth trying again soon.
    #[error("busy: {0}")]
    Busy(String),
    /// Would take too long again.
    #[error("timed out: {0}")]
    TimedOut(String),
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
pub struct CreateVirtualKeyInput {
    pub name: String,
    pub workload: String,
    pub owner: String,
    pub allowed_providers: Vec<String>,
    pub allowed_models: Vec<String>,
    pub rpm_limit: Option<i32>,
    pub tpm_limit: Option<i32>,
    #[serde(default)]
    pub expires_at: Option<DateTime<Utc>>,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub tags: Vec<String>,
}
