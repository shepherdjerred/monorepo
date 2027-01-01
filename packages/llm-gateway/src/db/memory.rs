use super::keys::new_key;
use super::traces::query_traces_mem;
use super::u64_to_i64;
use crate::db_usage::{SessionUsageQuery, SessionUsageSummary, summarize_session_usage_mem};
use crate::types::limits::{RateUsage, SharedBudget};
use crate::types::passthrough::ConnectPassthrough;
use crate::types::{
    BudgetPeriod, BudgetPolicy, CreateVirtualKeyInput, GatewayError, GatewayStore, KeepSaved,
    KillSwitch, KillSwitchScope, ModelAlias, Provider, ProviderPriority, QuotaSnapshot,
    SpendEventRecord, SpendSummaryRow, TraceArchiveRow, TraceQuery, VirtualKeyRecord,
    prefer_incoming_quota_plan,
};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use std::collections::HashMap;
use tokio::sync::{Notify, RwLock};
use uuid::Uuid;

#[derive(Debug, Default)]
pub(crate) struct MemoryState {
    pub(crate) virtual_keys: HashMap<Uuid, VirtualKeyRecord>,
    pub(super) budgets: HashMap<(Uuid, String), BudgetPolicy>,
    pub(super) shared_budgets: Vec<SharedBudget>,
    pub(super) rate_buckets: HashMap<(Uuid, DateTime<Utc>), RateUsage>,
    pub(crate) spend_events: Vec<SpendEventRecord>,
    aliases: HashMap<String, ModelAlias>,
    pub(super) kill_switches: HashMap<(String, String), KillSwitch>,
    quotas: HashMap<(String, String), QuotaSnapshot>,
    priorities: HashMap<String, ProviderPriority>,
    pub(super) passthroughs: HashMap<String, ConnectPassthrough>,
    pub(crate) traces: HashMap<(String, String), TraceArchiveRow>,
}

/// Thread-safe in-memory [`GatewayStore`] for unit/integration tests and local `--smoke` mode.
#[derive(Debug, Default)]
pub struct MemoryStore {
    pub(crate) state: RwLock<MemoryState>,
    pub(crate) spend_notify: Notify,
}

impl MemoryStore {
    /// Construct an empty in-memory store.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }
}

#[async_trait]
impl GatewayStore for MemoryStore {
    async fn health_check(&self) -> Result<(), GatewayError> {
        Ok(())
    }

    async fn find_virtual_key_by_hash(
        &self,
        key_hash: &str,
    ) -> Result<Option<VirtualKeyRecord>, GatewayError> {
        let guard = self.state.read().await;
        Ok(guard
            .virtual_keys
            .values()
            .find(|k| k.accepts_hash(key_hash))
            .cloned())
    }

    async fn list_virtual_keys(&self) -> Result<Vec<VirtualKeyRecord>, GatewayError> {
        let guard = self.state.read().await;
        let mut keys: Vec<VirtualKeyRecord> = guard.virtual_keys.values().cloned().collect();
        keys.sort_by_key(|b| std::cmp::Reverse(b.created_at));
        Ok(keys)
    }

    async fn create_virtual_key(
        &self,
        input: CreateVirtualKeyInput,
        key_prefix: String,
        key_hash: String,
    ) -> Result<VirtualKeyRecord, GatewayError> {
        let mut guard = self.state.write().await;
        if guard
            .virtual_keys
            .values()
            .any(|k| k.name == input.name || k.key_hash == key_hash)
        {
            return Err(GatewayError::BadRequest(format!(
                "virtual key '{}' or hash already exists",
                input.name
            )));
        }

        let record = new_key(input, key_prefix, key_hash);
        guard.virtual_keys.insert(record.id, record.clone());
        Ok(record)
    }

    async fn set_virtual_key_enabled(&self, id: Uuid, enabled: bool) -> Result<(), GatewayError> {
        let mut guard = self.state.write().await;
        let record = guard
            .virtual_keys
            .get_mut(&id)
            .ok_or_else(|| GatewayError::NotFound(format!("virtual key {id} not found")))?;
        record.enabled = enabled;
        record.revoked_at = if enabled {
            None
        } else {
            Some(record.revoked_at.unwrap_or_else(Utc::now))
        };
        Ok(())
    }

    async fn touch_virtual_key(&self, id: Uuid) -> Result<(), GatewayError> {
        if let Some(key) = self.state.write().await.virtual_keys.get_mut(&id) {
            key.last_used_at = Some(Utc::now());
        }
        Ok(())
    }

    async fn list_budgets(&self, key_id: Option<Uuid>) -> Result<Vec<BudgetPolicy>, GatewayError> {
        let guard = self.state.read().await;
        let mut items: Vec<BudgetPolicy> = guard
            .budgets
            .values()
            .filter(|b| key_id.is_none_or(|id| b.virtual_key_id == id))
            .cloned()
            .collect();
        items.sort_by_key(|b| std::cmp::Reverse(b.created_at));
        Ok(items)
    }

    async fn upsert_budget(
        &self,
        key_id: Uuid,
        period: BudgetPeriod,
        soft_limit_usd: Option<f64>,
        hard_limit_usd: f64,
    ) -> Result<BudgetPolicy, GatewayError> {
        let mut guard = self.state.write().await;
        let now = Utc::now();
        let composite = (key_id, period.as_str().to_owned());
        let policy = match guard.budgets.get(&composite) {
            Some(existing) => BudgetPolicy {
                id: existing.id,
                virtual_key_id: key_id,
                period,
                soft_limit_usd,
                hard_limit_usd,
                created_at: existing.created_at,
                updated_at: now,
            },
            None => BudgetPolicy {
                id: Uuid::new_v4(),
                virtual_key_id: key_id,
                period,
                soft_limit_usd,
                hard_limit_usd,
                created_at: now,
                updated_at: now,
            },
        };
        guard.budgets.insert(composite, policy.clone());
        Ok(policy)
    }

    async fn spend_since(&self, key_id: Uuid, since: DateTime<Utc>) -> Result<f64, GatewayError> {
        let guard = self.state.read().await;
        let total = guard
            .spend_events
            .iter()
            .filter(|e| e.virtual_key_id == Some(key_id) && e.created_at >= since)
            .map(SpendEventRecord::budget_usd)
            .sum();
        Ok(total)
    }

    async fn record_spend(&self, event: SpendEventRecord) -> Result<(), GatewayError> {
        let mut guard = self.state.write().await;
        guard.spend_events.push(event);
        drop(guard);
        self.spend_notify.notify_waiters();
        Ok(())
    }

    async fn summarize_spend(
        &self,
        since: DateTime<Utc>,
    ) -> Result<Vec<SpendSummaryRow>, GatewayError> {
        let guard = self.state.read().await;
        let mut grouped: HashMap<(String, &'static str, &'static str), SpendSummaryRow> =
            HashMap::new();

        for ev in guard.spend_events.iter().filter(|e| e.created_at >= since) {
            let key = (
                ev.caller.clone(),
                ev.provider.as_str(),
                ev.billing_mode.as_str(),
            );
            let entry = grouped.entry(key).or_insert_with(|| SpendSummaryRow {
                caller: ev.caller.clone(),
                provider: ev.provider.as_str().to_owned(),
                billing_mode: ev.billing_mode.as_str().to_owned(),
                total_cost_usd: 0.0,
                total_input_tokens: 0,
                total_output_tokens: 0,
                request_count: 0,
                unpriced_request_count: 0,
            });
            entry.total_cost_usd += ev.cost_usd;
            entry.total_input_tokens = entry
                .total_input_tokens
                .saturating_add(u64_to_i64(ev.usage.input_tokens));
            entry.total_output_tokens = entry
                .total_output_tokens
                .saturating_add(u64_to_i64(ev.usage.output_tokens));
            entry.request_count = entry.request_count.saturating_add(1);
            entry.unpriced_request_count += i64::from(ev.is_unpriced());
        }

        let mut rows: Vec<SpendSummaryRow> = grouped.into_values().collect();
        rows.sort_by(|a, b| b.total_cost_usd.total_cmp(&a.total_cost_usd));
        Ok(rows)
    }

    async fn summarize_session_usage(
        &self,
        query: SessionUsageQuery,
    ) -> Result<Vec<SessionUsageSummary>, GatewayError> {
        let guard = self.state.read().await;
        Ok(summarize_session_usage_mem(&guard.spend_events, query))
    }

    async fn list_aliases(&self) -> Result<Vec<ModelAlias>, GatewayError> {
        let guard = self.state.read().await;
        let mut items: Vec<ModelAlias> = guard.aliases.values().cloned().collect();
        items.sort_by(|a, b| a.alias.cmp(&b.alias));
        Ok(items)
    }

    async fn update_alias(
        &self,
        mut alias: ModelAlias,
        keep: KeepSaved,
    ) -> Result<ModelAlias, GatewayError> {
        let mut guard = self.state.write().await;
        if let Some(saved) = guard.aliases.get(&alias.alias) {
            if keep.fallback_chain {
                alias.fallback_chain.clone_from(&saved.fallback_chain);
            }
            if keep.retry_on_statuses {
                alias.retry_on_statuses.clone_from(&saved.retry_on_statuses);
            }
        }
        guard.aliases.insert(alias.alias.clone(), alias.clone());
        Ok(alias)
    }

    async fn delete_alias(&self, alias: &str) -> Result<(), GatewayError> {
        let mut guard = self.state.write().await;
        if guard.aliases.remove(alias).is_none() {
            return Err(GatewayError::NotFound(format!("alias '{alias}' not found")));
        }
        Ok(())
    }

    async fn list_kill_switches(&self) -> Result<Vec<KillSwitch>, GatewayError> {
        let guard = self.state.read().await;
        let mut items: Vec<KillSwitch> = guard.kill_switches.values().cloned().collect();
        items.sort_by_key(|b| std::cmp::Reverse(b.updated_at));
        Ok(items)
    }

    async fn upsert_kill_switch(
        &self,
        scope: KillSwitchScope,
        target: String,
        reason: String,
        active: bool,
    ) -> Result<KillSwitch, GatewayError> {
        let mut guard = self.state.write().await;
        let now = Utc::now();
        let composite = (scope.as_str().to_owned(), target.clone());
        let id = guard
            .kill_switches
            .get(&composite)
            .map_or_else(Uuid::new_v4, |k| k.id);
        let ks = KillSwitch {
            id,
            scope,
            target,
            reason,
            active,
            updated_at: now,
        };
        guard.kill_switches.insert(composite, ks.clone());
        Ok(ks)
    }

    async fn upsert_quota_snapshot(&self, snapshot: QuotaSnapshot) -> Result<(), GatewayError> {
        let mut guard = self.state.write().await;
        let key = (
            snapshot.provider.as_str().to_owned(),
            snapshot.account_key.clone(),
        );
        match guard.quotas.get_mut(&key) {
            Some(existing) => {
                if prefer_incoming_quota_plan(
                    &existing.source_cli,
                    existing.captured_at,
                    &snapshot.source_cli,
                    snapshot.captured_at,
                ) {
                    existing.source_cli = snapshot.source_cli;
                    existing.host = snapshot.host;
                    if snapshot.plan_tier.is_some() {
                        existing.plan_tier = snapshot.plan_tier;
                    }
                    if snapshot.credits_balance.is_some() {
                        existing.credits_balance = snapshot.credits_balance;
                    }
                    existing.captured_at = snapshot.captured_at;
                }
                for w in snapshot.windows {
                    if let Some(pos) = existing
                        .windows
                        .iter()
                        .position(|ew| ew.window_id == w.window_id)
                    {
                        existing.windows[pos] = w;
                    } else {
                        existing.windows.push(w);
                    }
                }
            }
            None => {
                guard.quotas.insert(key, snapshot);
            }
        }
        Ok(())
    }

    async fn list_quotas(&self) -> Result<Vec<QuotaSnapshot>, GatewayError> {
        let guard = self.state.read().await;
        let mut items: Vec<QuotaSnapshot> = guard.quotas.values().cloned().collect();
        items.sort_by(|a, b| {
            a.provider
                .as_str()
                .cmp(b.provider.as_str())
                .then_with(|| a.account_key.cmp(&b.account_key))
        });
        Ok(items)
    }

    async fn list_priorities(&self) -> Result<Vec<ProviderPriority>, GatewayError> {
        let guard = self.state.read().await;
        let mut items: Vec<ProviderPriority> = guard.priorities.values().cloned().collect();
        items.sort_by(|a, b| {
            a.priority
                .cmp(&b.priority)
                .then_with(|| a.provider.as_str().cmp(b.provider.as_str()))
        });
        Ok(items)
    }

    async fn set_priority(&self, provider: Provider, priority: i32) -> Result<(), GatewayError> {
        let mut guard = self.state.write().await;
        guard.priorities.insert(
            provider.as_str().to_owned(),
            ProviderPriority {
                provider: provider.into(),
                priority,
                updated_at: Utc::now(),
            },
        );
        Ok(())
    }

    async fn record_trace_archive(&self, row: TraceArchiveRow) -> Result<(), GatewayError> {
        let mut guard = self.state.write().await;
        let key = (row.trace_id.clone(), row.span_id.clone());
        guard.traces.insert(key, row);
        Ok(())
    }

    async fn query_traces(&self, query: TraceQuery) -> Result<Vec<TraceArchiveRow>, GatewayError> {
        let guard = self.state.read().await;
        Ok(query_traces_mem(&guard.traces, query))
    }
}
