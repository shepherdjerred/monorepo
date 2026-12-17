use crate::types::{
    BudgetPeriod, GatewayError, GatewayStore, KillSwitch, KillSwitchScope, Provider,
    VirtualKeyRecord,
};
use chrono::{DateTime, Datelike, Duration as ChronoDuration, Utc};
use std::collections::{HashMap, VecDeque};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::Mutex;
use uuid::Uuid;

const RATE_LIMIT_WINDOW: Duration = Duration::from_secs(60);

/// Result of evaluating gateway policy for an incoming request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PolicyDecision {
    pub provider: Provider,
    pub model: Option<String>,
    pub alias_applied: Option<String>,
    pub soft_budget_warnings: Vec<String>,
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
    ) -> Result<PolicyDecision, GatewayError> {
        if !key.enabled || key.revoked_at.is_some() {
            return Err(GatewayError::Forbidden(format!(
                "virtual key '{}' is disabled or revoked",
                key.name
            )));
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

        let soft_budget_warnings = self.check_budgets(key).await?;
        self.check_and_record_rate_limit(key, estimated_tokens)
            .await?;

        Ok(PolicyDecision {
            provider: resolved_provider,
            model: resolved_model,
            alias_applied,
            soft_budget_warnings,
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
                found.target_provider,
                Some(found.target_model),
                Some(found.alias),
            ));
        }

        Ok((route_provider, Some(model_name.to_owned()), None))
    }

    async fn check_budgets(&self, key: &VirtualKeyRecord) -> Result<Vec<String>, GatewayError> {
        let budgets = self.store.list_budgets(Some(key.id)).await?;
        if budgets.is_empty() {
            return Ok(Vec::new());
        }

        let now = Utc::now();
        let mut warnings = Vec::new();

        for budget in budgets {
            let since = period_start_utc(budget.period, now);
            let spent = self.store.spend_since(key.id, since).await?;
            if spent >= budget.hard_limit_usd {
                return Err(GatewayError::BudgetExceeded(format!(
                    "{} budget hard limit (${:.4}) reached for key '{}' (spent ${:.4})",
                    budget.period.as_str(),
                    budget.hard_limit_usd,
                    key.name,
                    spent
                )));
            }
            if let Some(soft) = budget.soft_limit_usd
                && spent >= soft
            {
                let msg = format!(
                    "{} budget soft limit (${:.4}) reached for key '{}' (spent ${:.4})",
                    budget.period.as_str(),
                    soft,
                    key.name,
                    spent
                );
                tracing::warn!(virtual_key = %key.name, period = budget.period.as_str(), spent_usd = spent, soft_limit_usd = soft, "soft budget threshold reached");
                warnings.push(msg);
            }
        }

        Ok(warnings)
    }

    async fn check_and_record_rate_limit(
        &self,
        key: &VirtualKeyRecord,
        estimated_tokens: u64,
    ) -> Result<(), GatewayError> {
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
                return Err(GatewayError::RateLimited(format!(
                    "RPM limit ({rpm_limit}) exceeded for key '{}'",
                    key.name
                )));
            }
            let max_rpm = usize::try_from(rpm_limit).unwrap_or(usize::MAX);
            if window.len() >= max_rpm {
                return Err(GatewayError::RateLimited(format!(
                    "RPM limit ({rpm_limit}/min) exceeded for key '{}'",
                    key.name
                )));
            }
        }

        if let Some(tpm_limit) = key.tpm_limit {
            if tpm_limit <= 0 {
                return Err(GatewayError::RateLimited(format!(
                    "TPM limit ({tpm_limit}) exceeded for key '{}'",
                    key.name
                )));
            }
            let max_tpm = u64::try_from(tpm_limit).unwrap_or(u64::MAX);
            let current_tokens: u64 = window
                .iter()
                .map(|&(_, t)| t)
                .fold(0_u64, u64::saturating_add);
            if current_tokens >= max_tpm
                || current_tokens.saturating_add(estimated_tokens) > max_tpm
            {
                return Err(GatewayError::RateLimited(format!(
                    "TPM limit ({tpm_limit}/min) exceeded for key '{}'",
                    key.name
                )));
            }
        }

        window.push_back((now, estimated_tokens));
        Ok(())
    }
}

fn check_global_and_key_kill_switches(
    switches: &[KillSwitch],
    key: &VirtualKeyRecord,
) -> Result<(), GatewayError> {
    let key_id_str = key.id.to_string();
    for ks in switches.iter().filter(|k| k.active) {
        match ks.scope {
            KillSwitchScope::Global => {
                return Err(GatewayError::KillSwitched(format!(
                    "global kill switch active: {}",
                    ks.reason
                )));
            }
            KillSwitchScope::VirtualKey if ks.target == key_id_str || ks.target == key.name => {
                return Err(GatewayError::KillSwitched(format!(
                    "virtual key '{}' kill-switched: {}",
                    key.name, ks.reason
                )));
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
) -> Result<(), GatewayError> {
    for ks in switches.iter().filter(|k| k.active) {
        match ks.scope {
            KillSwitchScope::Provider => {
                if ks.target.eq_ignore_ascii_case(route_provider.as_str())
                    || ks.target.eq_ignore_ascii_case(resolved_provider.as_str())
                {
                    return Err(GatewayError::KillSwitched(format!(
                        "provider '{}' kill-switched: {}",
                        resolved_provider.as_str(),
                        ks.reason
                    )));
                }
            }
            KillSwitchScope::Model => {
                let matches_req = requested_model.is_some_and(|m| m == ks.target);
                let matches_res = resolved_model.is_some_and(|m| m == ks.target);
                if matches_req || matches_res {
                    return Err(GatewayError::KillSwitched(format!(
                        "model '{}' kill-switched: {}",
                        ks.target, ks.reason
                    )));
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
) -> Result<(), GatewayError> {
    if !key.allowed_providers.is_empty() {
        let provider_ok = key.allowed_providers.iter().any(|allowed| {
            allowed == "*" || allowed.eq_ignore_ascii_case(resolved_provider.as_str())
        });
        if !provider_ok {
            return Err(GatewayError::Forbidden(format!(
                "virtual key '{}' is not permitted to use provider '{}'",
                key.name,
                resolved_provider.as_str()
            )));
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
            return Err(GatewayError::Forbidden(format!(
                "virtual key '{}' is not permitted to use model '{target_model}'",
                key.name
            )));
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
mod tests {
    use super::*;
    use crate::db::MemoryStore;
    use crate::types::{
        BillingMode, CreateVirtualKeyInput, ModelAlias, NormalizedUsage, SpendEventRecord,
    };

    async fn seed_key(
        store: &MemoryStore,
        rpm: Option<i32>,
        tpm: Option<i32>,
    ) -> Result<VirtualKeyRecord, GatewayError> {
        store
            .create_virtual_key(
                CreateVirtualKeyInput {
                    name: "test-key".to_owned(),
                    workload: "tests".to_owned(),
                    owner: "jerred".to_owned(),
                    allowed_providers: vec!["openai".to_owned(), "groq".to_owned()],
                    allowed_models: vec!["gpt-5".to_owned(), "llama-*".to_owned()],
                    rpm_limit: rpm,
                    tpm_limit: tpm,
                },
                "gw_11112222".to_owned(),
                "hash_test".to_owned(),
            )
            .await
    }

    #[tokio::test]
    async fn resolves_model_alias_and_checks_acl() -> Result<(), GatewayError> {
        let store = Arc::new(MemoryStore::new());
        let key = seed_key(&store, None, None).await?;
        store
            .upsert_alias(ModelAlias {
                alias: "fast".to_owned(),
                target_provider: Provider::Groq,
                target_model: "llama-3.3-70b".to_owned(),
                fallback_provider: None,
                fallback_model: None,
                enabled: true,
                updated_at: Utc::now(),
            })
            .await?;

        let engine = PolicyEngine::new(store);
        let decision = engine
            .evaluate_request(&key, Provider::Openai, Some("fast"), 100)
            .await?;
        assert_eq!(decision.provider, Provider::Groq);
        assert_eq!(decision.model.as_deref(), Some("llama-3.3-70b"));
        assert_eq!(decision.alias_applied.as_deref(), Some("fast"));

        let denied = engine
            .evaluate_request(&key, Provider::Anthropic, Some("claude-sonnet-4"), 100)
            .await;
        assert!(matches!(denied, Err(GatewayError::Forbidden(_))));
        Ok(())
    }

    #[tokio::test]
    async fn enforces_kill_switches() -> Result<(), GatewayError> {
        let store = Arc::new(MemoryStore::new());
        let key = seed_key(&store, None, None).await?;
        let engine = PolicyEngine::new(store.clone());

        store
            .upsert_kill_switch(
                KillSwitchScope::Model,
                "gpt-5".to_owned(),
                "incident".to_owned(),
                true,
            )
            .await?;

        let res = engine
            .evaluate_request(&key, Provider::Openai, Some("gpt-5"), 50)
            .await;
        assert!(matches!(res, Err(GatewayError::KillSwitched(_))));

        store
            .upsert_kill_switch(
                KillSwitchScope::Model,
                "gpt-5".to_owned(),
                "resolved".to_owned(),
                false,
            )
            .await?;
        engine
            .evaluate_request(&key, Provider::Openai, Some("gpt-5"), 50)
            .await?;

        store
            .upsert_kill_switch(
                KillSwitchScope::Global,
                "all".to_owned(),
                "emergency".to_owned(),
                true,
            )
            .await?;
        let global_res = engine
            .evaluate_request(&key, Provider::Openai, Some("gpt-5"), 50)
            .await;
        assert!(matches!(global_res, Err(GatewayError::KillSwitched(_))));
        Ok(())
    }

    #[tokio::test]
    async fn enforces_hard_budget_and_rate_limits() -> Result<(), GatewayError> {
        let store = Arc::new(MemoryStore::new());
        let key = seed_key(&store, Some(2), Some(500)).await?;
        store
            .upsert_budget(key.id, BudgetPeriod::Daily, Some(2.0), 5.0)
            .await?;

        let engine = PolicyEngine::new(store.clone());

        // Under budget & rate limits
        let d1 = engine
            .evaluate_request(&key, Provider::Openai, Some("gpt-5"), 300)
            .await?;
        assert!(d1.soft_budget_warnings.is_empty());

        // Exceeds TPM (300 + 300 > 500)
        let tpm_err = engine
            .evaluate_request(&key, Provider::Openai, Some("gpt-5"), 300)
            .await;
        assert!(matches!(tpm_err, Err(GatewayError::RateLimited(_))));

        // Second request within TPM (300 + 100 <= 500)
        engine
            .evaluate_request(&key, Provider::Openai, Some("gpt-5"), 100)
            .await?;

        // Third request hits RPM (2/min)
        let rpm_err = engine
            .evaluate_request(&key, Provider::Openai, Some("gpt-5"), 10)
            .await;
        assert!(matches!(rpm_err, Err(GatewayError::RateLimited(_))));

        // Record spend crossing hard limit
        store
            .record_spend(SpendEventRecord {
                id: Uuid::new_v4(),
                virtual_key_id: Some(key.id),
                caller: key.name.clone(),
                host: "local".to_owned(),
                billing_mode: BillingMode::Api,
                provider: Provider::Openai,
                model: "gpt-5".to_owned(),
                usage: NormalizedUsage::default(),
                cost_usd: 5.50,
                status_code: 200,
                duration_ms: 40,
                created_at: Utc::now(),
            })
            .await?;

        let fresh_engine = PolicyEngine::new(store);
        let budget_err = fresh_engine
            .evaluate_request(&key, Provider::Openai, Some("gpt-5"), 10)
            .await;
        assert!(matches!(budget_err, Err(GatewayError::BudgetExceeded(_))));
        Ok(())
    }
}
