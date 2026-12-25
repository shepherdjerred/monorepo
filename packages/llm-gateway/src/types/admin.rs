//! Changes and live usage behind the admin API.

use super::passthrough::PassthroughStore;
use super::{BudgetPeriod, GatewayError, Provider, SpendLedger, VirtualKeyRecord};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Deserializer, Serialize};
use std::collections::HashMap;
use uuid::Uuid;

tokio::task_local! {
    /// Who is making the current admin request, as recorded in the audit log.
    pub(crate) static ACTOR: String;
}

/// Changes to a virtual key. An absent field stays as it is; `null` clears a limit or the expiry.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VirtualKeyPatch {
    pub description: Option<String>,
    pub tags: Option<Vec<String>>,
    pub workload: Option<String>,
    pub owner: Option<String>,
    pub allowed_providers: Option<Vec<String>>,
    pub allowed_models: Option<Vec<String>>,
    #[serde(default, deserialize_with = "present")]
    pub rpm_limit: Option<Option<i32>>,
    #[serde(default, deserialize_with = "present")]
    pub tpm_limit: Option<Option<i32>>,
    #[serde(default, deserialize_with = "present")]
    pub expires_at: Option<Option<DateTime<Utc>>>,
}

pub(crate) fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    deserializer: D,
) -> Result<Option<Option<T>>, D::Error> {
    Option::deserialize(deserializer).map(Some)
}

/// What a virtual key spent recently, and what counts against its rate limits now.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
pub struct KeyUsage {
    pub spend_24h_usd: f64,
    /// Since the start of the UTC month.
    pub spend_mtd_usd: f64,
    /// Zero for a key without rate limits, whose requests are not counted.
    pub current_rpm: i64,
    pub current_tpm: i64,
}

/// Whose spend a budget caps.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BudgetOwner {
    VirtualKey(Uuid),
    Provider(Provider),
    AllProviders,
}

/// What counts against a budget.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct BudgetSpend {
    pub spent_usd: f64,
    pub estimated_usd: f64,
    pub reserved_usd: f64,
}

/// Where a budget stands in its current period.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct BudgetStanding {
    pub spent_usd: f64,
    /// For turns whose cost is unknown. Not part of `spent_usd`, but it counts as well.
    pub estimated_usd: f64,
    /// Held for batches that are admitted but not settled.
    pub reserved_usd: f64,
    pub remaining_usd: f64,
    /// Spent, estimated and reserved as a share of the hard limit. Requests are refused from 1.
    pub utilization_ratio: f64,
    pub resets_at: DateTime<Utc>,
    pub soft_exceeded: bool,
}

impl BudgetStanding {
    pub(crate) fn new(
        BudgetSpend {
            spent_usd,
            estimated_usd,
            reserved_usd,
        }: BudgetSpend,
        (soft_limit_usd, hard_limit_usd): (Option<f64>, f64),
        resets_at: DateTime<Utc>,
    ) -> Self {
        let debit = spent_usd + estimated_usd + reserved_usd;
        Self {
            spent_usd,
            estimated_usd,
            reserved_usd,
            remaining_usd: (hard_limit_usd - debit).max(0.0),
            utilization_ratio: if hard_limit_usd > 0.0 {
                debit / hard_limit_usd
            } else {
                1.0
            },
            resets_at,
            soft_exceeded: soft_limit_usd.is_some_and(|soft| debit >= soft),
        }
    }
}

/// One change to a key, budget, alias, kill switch or provider priority.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuditEntry {
    pub id: Uuid,
    pub actor: String,
    pub action: String,
    pub resource_type: String,
    pub resource_id: String,
    /// `{"before": …, "after": …}`, without key hashes.
    pub diff: serde_json::Value,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AuditQuery {
    pub resource_type: Option<String>,
    pub resource_id: Option<String>,
    /// Entries older than this one, for the next page.
    pub before: Option<Uuid>,
    pub limit: Option<i64>,
}

/// Policy changes and usage that only the admin API needs.
#[async_trait]
pub trait AdminStore: SpendLedger + PassthroughStore {
    async fn update_virtual_key(
        &self,
        id: Uuid,
        patch: VirtualKeyPatch,
    ) -> Result<VirtualKeyRecord, GatewayError>;
    /// Replace a key's secret. The old one keeps working until `previous_expires_at`, if given.
    async fn rotate_virtual_key(
        &self,
        id: Uuid,
        key_prefix: String,
        key_hash: String,
        previous_expires_at: Option<DateTime<Utc>>,
    ) -> Result<VirtualKeyRecord, GatewayError>;
    /// Revoke a key for good, drop its budgets and free its name. Its spend stays attributed to it.
    async fn delete_virtual_key(&self, id: Uuid) -> Result<(), GatewayError>;
    async fn delete_budget(&self, id: Uuid) -> Result<(), GatewayError>;
    async fn delete_shared_budget(&self, id: Uuid) -> Result<(), GatewayError>;
    async fn delete_kill_switch(&self, id: Uuid) -> Result<(), GatewayError>;
    /// Keys without usage are absent.
    async fn key_usage(&self, now: DateTime<Utc>) -> Result<HashMap<Uuid, KeyUsage>, GatewayError>;
    /// Settled spend and estimates since `since`, and what is reserved now.
    async fn budget_spend(
        &self,
        owner: BudgetOwner,
        since: DateTime<Utc>,
    ) -> Result<BudgetSpend, GatewayError>;
    async fn audit_log(&self, query: AuditQuery) -> Result<Vec<AuditEntry>, GatewayError>;
}

/// The first instant after `start`'s period.
pub(crate) fn period_end_utc(period: BudgetPeriod, start: DateTime<Utc>) -> DateTime<Utc> {
    match period {
        BudgetPeriod::Daily => start + chrono::Duration::days(1),
        BudgetPeriod::Weekly => start + chrono::Duration::weeks(1),
        BudgetPeriod::Monthly => start + chrono::Months::new(1),
    }
}
