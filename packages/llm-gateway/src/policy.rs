use crate::types::{
    BudgetPeriod, GatewayError, GatewayStore, KillSwitch, KillSwitchScope, PolicyRejection,
    Provider, RejectionReason, VirtualKeyRecord,
};
use chrono::{DateTime, Datelike, Duration as ChronoDuration, Utc};
use std::collections::{HashMap, VecDeque};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::Mutex;
use uuid::Uuid;
mod anthropic_batch;
const RATE_LIMIT_WINDOW: Duration = Duration::from_secs(60);

/// Result of evaluating gateway policy for an incoming request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PolicyDecision {
    pub provider: Provider,
    pub model: Option<String>,
    pub alias_applied: Option<String>,
    /// Budget periods whose soft limit is reached. The request still proceeds.
    pub soft_limits_exceeded: Vec<BudgetPeriod>,
}

/// Evaluates kill-switches, logical model aliases, key ACLs, budgets, and sliding-window rate limits.
pub struct PolicyEngine {
    store: Arc<dyn GatewayStore>,
    rate_windows: Mutex<HashMap<Uuid, VecDeque<(Instant, u64)>>>,
}

impl PolicyEngine {
    /// Create a new [`PolicyEngine`] backed by the provided [`GatewayStore`].
    #[must_use]
    pub fn new(store: Arc<dyn GatewayStore>) -> Self {
        Self {
            store,
            rate_windows: Mutex::new(HashMap::new()),
        }
    }

    /// Evaluate all policies for an authenticated virtual key and incoming request.
    pub async fn evaluate_request(
        &self,
        key: &VirtualKeyRecord,
        provider: Provider,
        requested_model: Option<&str>,
        estimated_tokens: u64,
    ) -> Result<PolicyDecision, PolicyRejection> {
        if !key.enabled || key.revoked_at.is_some() {
            return Err(PolicyRejection::new(
                RejectionReason::KeyDisabled,
                GatewayError::Forbidden(format!(
                    "virtual key '{}' is disabled or revoked",
                    key.name
                )),
            ));
        }

        let kill_switches = self.store.list_kill_switches().await?;
        check_global_and_key_kill_switches(&kill_switches, key)?;

        let (resolved_provider, resolved_model, alias_applied) =
            self.resolve_alias(provider, requested_model).await?;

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

        let soft_limits_exceeded = self.check_budgets(key).await?;
        self.check_and_record_rate_limit(key, estimated_tokens)
            .await?;

        Ok(PolicyDecision {
            provider: resolved_provider,
            model: resolved_model,
            alias_applied,
            soft_limits_exceeded,
        })
    }

    async fn resolve_alias(
        &self,
        route_provider: Provider,
        requested_model: Option<&str>,
    ) -> Result<(Provider, Option<String>, Option<String>), GatewayError> {
        let Some(model_name) = requested_model else {
            return Ok((route_provider, None, None));
        };

        let aliases = self.store.list_aliases().await?;
        if let Some(found) = aliases
            .into_iter()
            .find(|a| a.enabled && a.alias == model_name)
        {
            return Ok((
                found.active_target()?,
                Some(found.target_model),
                Some(found.alias),
            ));
        }

        Ok((route_provider, Some(model_name.to_owned()), None))
    }

    async fn check_budgets(
        &self,
        key: &VirtualKeyRecord,
    ) -> Result<Vec<BudgetPeriod>, PolicyRejection> {
        let budgets = self.store.list_budgets(Some(key.id)).await?;
        if budgets.is_empty() {
            return Ok(Vec::new());
        }

        let now = Utc::now();
        let mut soft_limits_exceeded = Vec::new();

        for budget in budgets {
            let since = period_start_utc(budget.period, now);
            let spent = self.store.budget_debit_since(key.id, since).await?;
            if spent >= budget.hard_limit_usd {
                return Err(PolicyRejection::new(
                    budget.period.into(),
                    GatewayError::BudgetExceeded(format!(
                        "{} budget hard limit (${:.4}) reached for key '{}' (spent ${:.4})",
                        budget.period.as_str(),
                        budget.hard_limit_usd,
                        key.name,
                        spent
                    )),
                ));
            }
            if let Some(soft) = budget.soft_limit_usd
                && spent >= soft
            {
                tracing::warn!(virtual_key = %key.name, period = budget.period.as_str(), spent_usd = spent, soft_limit_usd = soft, "soft budget threshold reached");
                soft_limits_exceeded.push(budget.period);
            }
        }

        Ok(soft_limits_exceeded)
    }

    async fn check_and_record_rate_limit(
        &self,
        key: &VirtualKeyRecord,
        estimated_tokens: u64,
    ) -> Result<(), PolicyRejection> {
        if key.rpm_limit.is_none() && key.tpm_limit.is_none() {
            return Ok(());
        }

        let now = Instant::now();
        let mut guard = self.rate_windows.lock().await;
        let window = guard.entry(key.id).or_default();

        while let Some(&(ts, _)) = window.front() {
            if now.saturating_duration_since(ts) >= RATE_LIMIT_WINDOW {
                window.pop_front();
            } else {
                break;
            }
        }

        if let Some(rpm_limit) = key.rpm_limit {
            if rpm_limit <= 0 {
                return Err(PolicyRejection::new(
                    RejectionReason::RpmLimit,
                    GatewayError::RateLimited(format!(
                        "RPM limit ({rpm_limit}) exceeded for key '{}'",
                        key.name
                    )),
                ));
            }
            let max_rpm = usize::try_from(rpm_limit).unwrap_or(usize::MAX);
            if window.len() >= max_rpm {
                return Err(PolicyRejection::new(
                    RejectionReason::RpmLimit,
                    GatewayError::RateLimited(format!(
                        "RPM limit ({rpm_limit}/min) exceeded for key '{}'",
                        key.name
                    )),
                ));
            }
        }

        if let Some(tpm_limit) = key.tpm_limit {
            if tpm_limit <= 0 {
                return Err(PolicyRejection::new(
                    RejectionReason::TpmLimit,
                    GatewayError::RateLimited(format!(
                        "TPM limit ({tpm_limit}) exceeded for key '{}'",
                        key.name
                    )),
                ));
            }
            let max_tpm = u64::try_from(tpm_limit).unwrap_or(u64::MAX);
            let current_tokens: u64 = window
                .iter()
                .map(|&(_, t)| t)
                .fold(0_u64, u64::saturating_add);
            if current_tokens >= max_tpm
                || current_tokens.saturating_add(estimated_tokens) > max_tpm
            {
                return Err(PolicyRejection::new(
                    RejectionReason::TpmLimit,
                    GatewayError::RateLimited(format!(
                        "TPM limit ({tpm_limit}/min) exceeded for key '{}'",
                        key.name
                    )),
                ));
            }
        }

        window.push_back((now, estimated_tokens));
        Ok(())
    }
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

fn period_start_utc(period: BudgetPeriod, now: DateTime<Utc>) -> DateTime<Utc> {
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
