use crate::types::limits::{BudgetScope, RateAdmission, RateOutcome, SoftLimit};
use crate::types::{
    BudgetPeriod, GatewayError, GatewayStore, KillSwitch, KillSwitchScope, ModelAlias,
    PolicyRejection, Provider, RejectionReason, RouteTarget, VirtualKeyRecord,
};
use chrono::{DateTime, Datelike, Duration as ChronoDuration, Utc};
use std::sync::Arc;
mod anthropic_batch;

/// Result of evaluating gateway policy for an incoming request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PolicyDecision {
    pub provider: Provider,
    pub model: Option<String>,
    pub alias_applied: Option<String>,
    pub soft_limits_exceeded: Vec<SoftLimit>,
    /// Where the request was counted, for a key with rate limits.
    pub admission: Option<RateAdmission>,
    /// Where to go, in order, if `provider` fails with one of `retry_on_statuses`.
    pub fallbacks: Vec<RouteTarget>,
    pub retry_on_statuses: Vec<u16>,
}

/// Evaluates kill-switches, logical model aliases, key ACLs, budgets, and rate limits.
pub struct PolicyEngine {
    store: Arc<dyn GatewayStore>,
}

impl PolicyEngine {
    /// Create a new [`PolicyEngine`] backed by the provided [`GatewayStore`].
    #[must_use]
    pub const fn new(store: Arc<dyn GatewayStore>) -> Self {
        Self { store }
    }

    /// Evaluate all policies for an authenticated virtual key and incoming request.
    pub async fn evaluate_request(
        &self,
        key: &VirtualKeyRecord,
        provider: Provider,
        requested_model: Option<&str>,
        estimated_tokens: u64,
    ) -> Result<PolicyDecision, PolicyRejection> {
        check_key_active(key)?;

        let kill_switches = self.store.list_kill_switches().await?;
        check_global_and_key_kill_switches(&kill_switches, key)?;

        let alias = self.find_alias(requested_model).await?;
        let (resolved_provider, resolved_model) = match &alias {
            Some(alias) => (alias.active_target()?, Some(alias.target_model.clone())),
            None => (provider, requested_model.map(str::to_owned)),
        };

        check_provider_and_model_kill_switches(
            &kill_switches,
            provider,
            requested_model,
            resolved_provider,
            resolved_model.as_deref(),
        )?;

        check_key_permissions(
            key,
            resolved_provider,
            requested_model,
            resolved_model.as_deref(),
        )?;

        let soft_limits_exceeded = self.check_budgets(key, resolved_provider).await?;
        let admission = self.admit(key, estimated_tokens).await?;

        Ok(PolicyDecision {
            provider: resolved_provider,
            model: resolved_model,
            soft_limits_exceeded,
            admission,
            fallbacks: alias
                .as_ref()
                .map(ModelAlias::fallbacks)
                .unwrap_or_default(),
            retry_on_statuses: alias
                .as_ref()
                .map(|alias| alias.retry_on_statuses.clone())
                .unwrap_or_default(),
            alias_applied: alias.map(|alias| alias.alias),
        })
    }

    /// Check a request already admitted against a fallback target, as if it had been named
    /// directly. The key must allow the fallback model itself; allowing the alias is not enough.
    pub(crate) async fn evaluate_fallback(
        &self,
        key: &VirtualKeyRecord,
        target: &RouteTarget,
    ) -> Result<Vec<SoftLimit>, PolicyRejection> {
        let (provider, model) = (target.provider, Some(target.model.as_str()));
        let kill_switches = self.store.list_kill_switches().await?;
        check_global_and_key_kill_switches(&kill_switches, key)?;
        check_provider_and_model_kill_switches(&kill_switches, provider, model, provider, model)?;
        check_key_permissions(key, provider, model, model)?;
        self.check_budgets(key, provider).await
    }

    pub(crate) async fn find_alias(
        &self,
        requested_model: Option<&str>,
    ) -> Result<Option<ModelAlias>, GatewayError> {
        let Some(name) = requested_model else {
            return Ok(None);
        };
        let aliases = self.store.list_aliases().await?;
        Ok(aliases
            .into_iter()
            .find(|alias| alias.enabled && alias.alias == name))
    }

    /// Check the key's budgets, then those shared by all keys using `provider`.
    async fn check_budgets(
        &self,
        key: &VirtualKeyRecord,
        provider: Provider,
    ) -> Result<Vec<SoftLimit>, PolicyRejection> {
        let now = Utc::now();
        let mut soft_limits_exceeded = Vec::new();

        for budget in self.store.list_budgets(Some(key.id)).await? {
            let since = period_start_utc(budget.period, now);
            let check = BudgetCheck {
                scope: BudgetScope::VirtualKey,
                period: budget.period,
                soft_limit_usd: budget.soft_limit_usd,
                hard_limit_usd: budget.hard_limit_usd,
                spent_usd: self.store.budget_debit_since(key.id, since).await?,
            };
            soft_limits_exceeded.extend(check.evaluate(&format!("key '{}'", key.name))?);
        }
        for budget in self.store.list_shared_budgets().await? {
            if !budget.applies_to(provider) {
                continue;
            }
            let since =
                budget_period_start(budget.period, now, budget.enforcement.billing_cycle_day);
            let catalog_debit = self
                .store
                .shared_debit_since(budget.provider, since)
                .await?;
            let spent_usd = match (
                budget.provider,
                budget.enforcement.billing_account_id.as_deref(),
            ) {
                (Some(provider), Some(account)) => {
                    self.store
                        .provider_budget_debit_since(provider, account, since)
                        .await?
                }
                _ => catalog_debit,
            };
            let check = BudgetCheck {
                scope: budget.scope(),
                period: budget.period,
                soft_limit_usd: budget.soft_limit_usd,
                hard_limit_usd: if budget.enforcement.warning_only {
                    f64::INFINITY
                } else {
                    budget.hard_limit_usd
                },
                spent_usd,
            };
            let owner = budget.provider.map_or_else(
                || "all providers".to_owned(),
                |capped| format!("provider '{}'", capped.as_str()),
            );
            let warning = check.evaluate(&owner)?;
            if warning.is_none() && budget.enforcement.billing_account_id.is_some() {
                soft_limits_exceeded.extend(
                    BudgetCheck {
                        spent_usd: catalog_debit,
                        hard_limit_usd: f64::INFINITY,
                        ..check
                    }
                    .evaluate(&owner)?,
                );
            } else {
                soft_limits_exceeded.extend(warning);
            }
        }

        Ok(soft_limits_exceeded)
    }

    /// Count the request against the key's limits. `None` when the key has none.
    async fn admit(
        &self,
        key: &VirtualKeyRecord,
        estimated_tokens: u64,
    ) -> Result<Option<RateAdmission>, PolicyRejection> {
        if key.rpm_limit.is_none() && key.tpm_limit.is_none() {
            return Ok(None);
        }
        let reason = match self.store.admit_request(key, estimated_tokens).await? {
            RateOutcome::Admitted(admission) => return Ok(Some(admission)),
            RateOutcome::Limited(reason) => reason,
        };
        let (name, limit) = if reason == RejectionReason::RpmLimit {
            ("RPM", key.rpm_limit)
        } else {
            ("TPM", key.tpm_limit)
        };
        Err(PolicyRejection::new(
            reason,
            GatewayError::RateLimited(format!(
                "{name} limit ({}/min) exceeded for key '{}'",
                limit.unwrap_or_default(),
                key.name
            )),
        ))
    }
}

struct BudgetCheck {
    scope: BudgetScope,
    period: BudgetPeriod,
    soft_limit_usd: Option<f64>,
    hard_limit_usd: f64,
    spent_usd: f64,
}

impl BudgetCheck {
    fn evaluate(&self, owner: &str) -> Result<Option<SoftLimit>, PolicyRejection> {
        let Self {
            scope,
            period,
            spent_usd,
            ..
        } = *self;
        if spent_usd >= self.hard_limit_usd {
            return Err(PolicyRejection::new(
                scope.rejection(period),
                GatewayError::BudgetExceeded(format!(
                    "{} budget hard limit (${:.4}) reached for {owner} (spent ${spent_usd:.4})",
                    period.as_str(),
                    self.hard_limit_usd,
                )),
            ));
        }
        let Some(soft) = self.soft_limit_usd.filter(|soft| spent_usd >= *soft) else {
            return Ok(None);
        };
        tracing::warn!(
            owner,
            period = period.as_str(),
            spent_usd,
            soft_limit_usd = soft,
            "soft budget threshold reached"
        );
        Ok(Some(SoftLimit { scope, period }))
    }
}

/// Refuse a key that was turned off or has run out.
pub(crate) fn check_key_active(key: &VirtualKeyRecord) -> Result<(), PolicyRejection> {
    if !key.enabled || key.revoked_at.is_some() {
        return Err(PolicyRejection::new(
            RejectionReason::KeyDisabled,
            GatewayError::Forbidden(format!("virtual key '{}' is disabled or revoked", key.name)),
        ));
    }
    if key.expires_at.is_some_and(|at| at <= Utc::now()) {
        return Err(PolicyRejection::new(
            RejectionReason::KeyExpired,
            GatewayError::Forbidden(format!("virtual key '{}' has expired", key.name)),
        ));
    }
    Ok(())
}

fn check_global_and_key_kill_switches(
    switches: &[KillSwitch],
    key: &VirtualKeyRecord,
) -> Result<(), PolicyRejection> {
    let key_id_str = key.id.to_string();
    for ks in switches.iter().filter(|k| k.active) {
        match ks.scope {
            KillSwitchScope::Global => {
                return Err(PolicyRejection::new(
                    RejectionReason::KillSwitch,
                    GatewayError::KillSwitched(format!("global kill switch active: {}", ks.reason)),
                ));
            }
            KillSwitchScope::VirtualKey if ks.target == key_id_str || ks.target == key.name => {
                return Err(PolicyRejection::new(
                    RejectionReason::KillSwitch,
                    GatewayError::KillSwitched(format!(
                        "virtual key '{}' kill-switched: {}",
                        key.name, ks.reason
                    )),
                ));
            }
            _ => {}
        }
    }
    Ok(())
}

fn check_provider_and_model_kill_switches(
    switches: &[KillSwitch],
    route_provider: Provider,
    requested_model: Option<&str>,
    resolved_provider: Provider,
    resolved_model: Option<&str>,
) -> Result<(), PolicyRejection> {
    for ks in switches.iter().filter(|k| k.active) {
        match ks.scope {
            KillSwitchScope::Provider => {
                if ks.target.eq_ignore_ascii_case(route_provider.as_str())
                    || ks.target.eq_ignore_ascii_case(resolved_provider.as_str())
                {
                    return Err(PolicyRejection::new(
                        RejectionReason::KillSwitch,
                        GatewayError::KillSwitched(format!(
                            "provider '{}' kill-switched: {}",
                            resolved_provider.as_str(),
                            ks.reason
                        )),
                    ));
                }
            }
            KillSwitchScope::Model => {
                let matches_req = requested_model.is_some_and(|m| m == ks.target);
                let matches_res = resolved_model.is_some_and(|m| m == ks.target);
                if matches_req || matches_res {
                    return Err(PolicyRejection::new(
                        RejectionReason::KillSwitch,
                        GatewayError::KillSwitched(format!(
                            "model '{}' kill-switched: {}",
                            ks.target, ks.reason
                        )),
                    ));
                }
            }
            KillSwitchScope::Global | KillSwitchScope::VirtualKey => {}
        }
    }
    Ok(())
}

fn check_key_permissions(
    key: &VirtualKeyRecord,
    resolved_provider: Provider,
    requested_model: Option<&str>,
    resolved_model: Option<&str>,
) -> Result<(), PolicyRejection> {
    if !key.allowed_providers.is_empty() {
        let provider_ok = key.allowed_providers.iter().any(|allowed| {
            allowed == "*" || allowed.eq_ignore_ascii_case(resolved_provider.as_str())
        });
        if !provider_ok {
            return Err(PolicyRejection::new(
                RejectionReason::ProviderDenied,
                GatewayError::Forbidden(format!(
                    "virtual key '{}' is not permitted to use provider '{}'",
                    key.name,
                    resolved_provider.as_str()
                )),
            ));
        }
    }

    if !key.allowed_models.is_empty()
        && let Some(target_model) = resolved_model.or(requested_model)
    {
        let model_ok = key.allowed_models.iter().any(|pattern| {
            model_matches(pattern, target_model)
                || requested_model.is_some_and(|req| model_matches(pattern, req))
        });
        if !model_ok {
            return Err(PolicyRejection::new(
                RejectionReason::ModelDenied,
                GatewayError::Forbidden(format!(
                    "virtual key '{}' is not permitted to use model '{target_model}'",
                    key.name
                )),
            ));
        }
    }

    Ok(())
}

fn model_matches(pattern: &str, model: &str) -> bool {
    if pattern == "*" || pattern == model {
        return true;
    }
    if let Some(prefix) = pattern.strip_suffix('*') {
        return model.starts_with(prefix);
    }
    false
}

pub(crate) fn budget_period_start(
    period: BudgetPeriod,
    now: DateTime<Utc>,
    cycle_day: Option<i16>,
) -> DateTime<Utc> {
    let Some(cycle_day) = cycle_day else {
        return period_start_utc(period, now);
    };
    let this_month = period_start_utc(BudgetPeriod::Monthly, now);
    let this_cycle = monthly_cycle_at(this_month, cycle_day);
    if this_cycle <= now {
        this_cycle
    } else {
        monthly_cycle_at(this_month - chrono::Months::new(1), cycle_day)
    }
}

pub(crate) fn monthly_cycle_at(month_start: DateTime<Utc>, cycle_day: i16) -> DateTime<Utc> {
    let next_month = month_start + chrono::Months::new(1);
    let days = (next_month - month_start).num_days();
    month_start + ChronoDuration::days(i64::from(cycle_day).min(days) - 1)
}

pub(crate) fn period_start_utc(period: BudgetPeriod, now: DateTime<Utc>) -> DateTime<Utc> {
    let today_midnight = now
        .date_naive()
        .and_hms_opt(0, 0, 0)
        .map(|dt| DateTime::<Utc>::from_naive_utc_and_offset(dt, Utc));

    match period {
        BudgetPeriod::Daily => today_midnight.unwrap_or_else(|| now - ChronoDuration::days(1)),
        BudgetPeriod::Weekly => {
            let days_from_monday = i64::from(now.weekday().num_days_from_monday());
            today_midnight
                .map(|dt| dt - ChronoDuration::days(days_from_monday))
                .unwrap_or_else(|| now - ChronoDuration::weeks(1))
        }
        BudgetPeriod::Monthly => chrono::NaiveDate::from_ymd_opt(now.year(), now.month(), 1)
            .and_then(|d| d.and_hms_opt(0, 0, 0))
            .map(|dt| DateTime::<Utc>::from_naive_utc_and_offset(dt, Utc))
            .unwrap_or_else(|| now - ChronoDuration::days(30)),
    }
}

#[cfg(test)]
mod tests;
