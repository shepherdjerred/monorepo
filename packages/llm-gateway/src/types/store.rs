use super::{
    AgyQuotaResponse, BudgetPeriod, BudgetPolicy, CapturedTurn, CreateVirtualKeyInput,
    DailySpendRow, GatewayError, KeepSaved, KillSwitch, KillSwitchScope, ModelAlias, Provider,
    ProviderPriority, QuotaSnapshot, RejectionReason, SessionUsageQuery, SessionUsageSummary,
    SpendEventRecord, SpendSummaryRow, TraceArchiveRow, TraceQuery, VirtualKeyRecord,
};
use crate::types::body_cut::BodyCut;
use crate::types::limits::{LimitStore, SoftLimit};
use crate::types::passthrough::UnrecordedReason;
use crate::types::routing::FallbackAttempt;
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// Counts returned by [`SpendLedger::import_legacy_traces`].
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
pub trait GatewayStore: LimitStore {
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
    /// Record that a key authenticated, to the minute.
    async fn touch_virtual_key(&self, _id: Uuid) -> Result<(), GatewayError> {
        Ok(())
    }
    async fn list_budgets(&self, key_id: Option<Uuid>) -> Result<Vec<BudgetPolicy>, GatewayError>;
    async fn upsert_budget(
        &self,
        key_id: Uuid,
        period: BudgetPeriod,
        soft_limit_usd: Option<f64>,
        hard_limit_usd: f64,
    ) -> Result<BudgetPolicy, GatewayError>;
    async fn spend_since(&self, key_id: Uuid, since: DateTime<Utc>) -> Result<f64, GatewayError>;
    /// Budget debit includes reservations that have been admitted but not yet settled.
    async fn budget_debit_since(&self, id: Uuid, from: DateTime<Utc>) -> Result<f64, GatewayError> {
        self.spend_since(id, from).await
    }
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
    async fn upsert_alias(&self, alias: ModelAlias) -> Result<ModelAlias, GatewayError> {
        self.update_alias(alias, KeepSaved::default()).await
    }
    /// Save an alias in one step. Reading the kept fields first would let two updates undo each
    /// other. A new alias takes them from `alias`.
    async fn update_alias(
        &self,
        alias: ModelAlias,
        keep: KeepSaved,
    ) -> Result<ModelAlias, GatewayError>;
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

/// Spend reporting and legacy import for the admin API.
#[async_trait]
pub trait SpendLedger: Send + Sync {
    async fn daily_spend(
        &self,
        since: DateTime<Utc>,
        until: DateTime<Utc>,
    ) -> Result<Vec<DailySpendRow>, GatewayError>;
    async fn import_legacy_traces(
        &self,
        rows: Vec<(TraceArchiveRow, SpendEventRecord)>,
    ) -> Result<TraceImportOutcome, GatewayError>;
}

#[async_trait]
pub trait TelemetrySink: Send + Sync {
    /// Record a turn, once there is room for its bodies or after a short wait.
    async fn record_turn(&self, turn: CapturedTurn);
    /// Record a turn at once, without its bodies if there is no room for them.
    async fn record_turn_now(&self, turn: CapturedTurn) {
        self.record_turn(turn).await;
    }
    async fn record_quota(&self, snapshot: QuotaSnapshot);
    fn record_agy_quota_response(&self, _response: AgyQuotaResponse) {}
    async fn record_budget_rejected(
        &self,
        caller: &str,
        provider: Provider,
        reason: RejectionReason,
    );
    fn record_soft_limit_exceeded(&self, _caller: &str, _provider: Provider, _limit: SoftLimit) {}
    fn record_fallback_attempt(&self, _attempt: FallbackAttempt) {}
    /// A subscription host was passed on without being decrypted.
    fn record_unrecorded_tunnel(&self, _host: &str, _reason: UnrecordedReason) {}
    /// The archive will have less than the whole of a body.
    fn record_body_cut(&self, _reason: BodyCut) {}
}
