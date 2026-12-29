//! Budgets and rate limits that every gateway replica enforces together.

use super::{BudgetPeriod, GatewayError, Provider, RejectionReason, VirtualKeyRecord};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub(crate) const RATE_LIMIT_WINDOW_SECONDS: i64 = 60;

/// A cap on API spend across virtual keys.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SharedBudget {
    pub id: Uuid,
    /// `None` caps every provider together.
    pub provider: Option<Provider>,
    pub period: BudgetPeriod,
    pub soft_limit_usd: Option<f64>,
    pub hard_limit_usd: f64,
    #[serde(default)]
    pub enforcement: SharedBudgetEnforcement,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SharedBudgetEnforcement {
    #[serde(default)]
    pub warning_only: bool,
    pub billing_cycle_day: Option<i16>,
    pub billing_account_id: Option<String>,
}

impl SharedBudget {
    pub(crate) const fn scope(&self) -> BudgetScope {
        match self.provider {
            Some(_) => BudgetScope::Provider,
            None => BudgetScope::Global,
        }
    }

    pub(crate) fn applies_to(&self, provider: Provider) -> bool {
        self.provider.is_none_or(|capped| capped == provider)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum BudgetScope {
    VirtualKey,
    Provider,
    Global,
}

impl BudgetScope {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::VirtualKey => "virtual_key",
            Self::Provider => "provider",
            Self::Global => "global",
        }
    }

    pub(crate) const fn rejection(self, period: BudgetPeriod) -> RejectionReason {
        match (self, period) {
            (Self::Provider, _) => RejectionReason::BudgetProvider,
            (Self::Global, _) => RejectionReason::BudgetGlobal,
            (Self::VirtualKey, BudgetPeriod::Daily) => RejectionReason::BudgetDaily,
            (Self::VirtualKey, BudgetPeriod::Weekly) => RejectionReason::BudgetWeekly,
            (Self::VirtualKey, BudgetPeriod::Monthly) => RejectionReason::BudgetMonthly,
        }
    }
}

/// A budget whose soft limit is reached. The request still proceeds.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct SoftLimit {
    pub scope: BudgetScope,
    pub period: BudgetPeriod,
}

/// Where an admitted request was counted, so its tokens can be corrected once they are known.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RateAdmission {
    pub key_id: Uuid,
    pub bucket: DateTime<Utc>,
    pub estimated_tokens: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RateOutcome {
    Admitted(RateAdmission),
    /// `RpmLimit` or `TpmLimit`.
    Limited(RejectionReason),
}

/// What a key used in the current window.
#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct RateUsage {
    pub(crate) requests: i64,
    pub(crate) tokens: i64,
}

impl RateUsage {
    pub(crate) fn refusal(
        self,
        key: &VirtualKeyRecord,
        estimated_tokens: u64,
    ) -> Option<RejectionReason> {
        let estimated = i64::try_from(estimated_tokens).unwrap_or(i64::MAX);
        if key
            .rpm_limit
            .is_some_and(|limit| self.requests >= i64::from(limit))
        {
            Some(RejectionReason::RpmLimit)
        } else if key.tpm_limit.map(i64::from).is_some_and(|limit| {
            self.tokens >= limit || self.tokens.saturating_add(estimated) > limit
        }) {
            Some(RejectionReason::TpmLimit)
        } else {
            None
        }
    }
}

#[async_trait]
pub trait LimitStore: Send + Sync {
    async fn list_shared_budgets(&self) -> Result<Vec<SharedBudget>, GatewayError>;
    async fn upsert_shared_budget(
        &self,
        provider: Option<Provider>,
        period: BudgetPeriod,
        soft_limit_usd: Option<f64>,
        hard_limit_usd: f64,
    ) -> Result<SharedBudget, GatewayError> {
        self.upsert_shared_budget_with_enforcement(
            provider,
            period,
            soft_limit_usd,
            hard_limit_usd,
            SharedBudgetEnforcement::default(),
        )
        .await
    }
    async fn upsert_shared_budget_with_enforcement(
        &self,
        provider: Option<Provider>,
        period: BudgetPeriod,
        soft_limit_usd: Option<f64>,
        hard_limit_usd: f64,
        enforcement: SharedBudgetEnforcement,
    ) -> Result<SharedBudget, GatewayError>;
    async fn provider_budget_debit_since(
        &self,
        provider: Provider,
        account: &str,
        since: DateTime<Utc>,
    ) -> Result<f64, GatewayError>;
    /// API spend plus unsettled batch reservations, for one provider or for all of them.
    async fn shared_debit_since(
        &self,
        provider: Option<Provider>,
        since: DateTime<Utc>,
    ) -> Result<f64, GatewayError>;
    /// Count one request against the key's limits, unless it would exceed them.
    async fn admit_request(
        &self,
        key: &VirtualKeyRecord,
        estimated_tokens: u64,
    ) -> Result<RateOutcome, GatewayError>;
    /// Add `delta` tokens to a request's bucket, or to the current one when `bucket` is `None`.
    async fn adjust_rate_tokens(
        &self,
        key_id: Uuid,
        bucket: Option<DateTime<Utc>>,
        delta: i64,
    ) -> Result<(), GatewayError>;
}

/// Replace a request's estimated tokens with what it used.
pub(crate) async fn settle_admission(
    store: &dyn LimitStore,
    admission: &RateAdmission,
    used_tokens: u64,
) {
    let signed = |tokens| i64::try_from(tokens).unwrap_or(i64::MAX);
    let delta = signed(used_tokens) - signed(admission.estimated_tokens);
    if delta == 0 {
        return;
    }
    if let Err(err) = store
        .adjust_rate_tokens(admission.key_id, Some(admission.bucket), delta)
        .await
    {
        tracing::warn!(error = %err, "failed to correct rate-limit token count");
    }
}

/// Give back the estimate of a request that no provider received.
pub(crate) async fn release_admission(store: &dyn LimitStore, admission: Option<&RateAdmission>) {
    if let Some(admission) = admission {
        settle_admission(store, admission, 0).await;
    }
}
