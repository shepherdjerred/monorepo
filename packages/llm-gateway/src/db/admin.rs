//! [`AdminStore`] for the PostgreSQL and in-memory stores.

use super::keys::key_not_found;
use super::{MemoryStore, PostgresStore, map_sqlx_err};
use crate::anthropic_batch::ledger::{estimated_since, reserved_usd};
use crate::db::report_pool::report;
use crate::types::admin::{
    ACTOR, AdminStore, AuditEntry, AuditQuery, BudgetOwner, BudgetSpend, KeyUsage, VirtualKeyPatch,
};
use crate::types::limits::{LimitStore, RATE_LIMIT_WINDOW_SECONDS};
use crate::types::{
    BillingMode, GatewayError, GatewayStore, Provider, SpendEventRecord, VirtualKeyRecord,
};
use async_trait::async_trait;
use chrono::{DateTime, Duration, Utc};
use sqlx::{Postgres, Transaction};
use std::collections::HashMap;
use uuid::Uuid;

mod passthrough;

impl PostgresStore {
    /// A transaction whose changes the audit log attributes to the caller of the admin API.
    pub(crate) async fn policy_change(&self) -> Result<Transaction<'_, Postgres>, GatewayError> {
        let db_error = |err| map_sqlx_err("begin policy change", err);
        let actor = ACTOR
            .try_with(Clone::clone)
            .unwrap_or_else(|_| "gateway".to_owned());
        let mut tx = self.pool.begin().await.map_err(db_error)?;
        sqlx::query("SELECT set_config('llm_gateway.actor', $1, TRUE)")
            .bind(actor)
            .execute(&mut *tx)
            .await
            .map_err(db_error)?;
        Ok(tx)
    }

    pub(crate) async fn delete_policy(
        &self,
        statement: &'static str,
        what: &str,
        id: Uuid,
    ) -> Result<(), GatewayError> {
        let db_error = |err| map_sqlx_err(what, err);
        let mut tx = self.policy_change().await?;
        let result = sqlx::query(statement)
            .bind(id)
            .execute(&mut *tx)
            .await
            .map_err(db_error)?;
        found(result.rows_affected() > 0, what, id)?;
        tx.commit().await.map_err(db_error)
    }
}

type AuditRow = (
    Uuid,
    String,
    String,
    String,
    String,
    serde_json::Value,
    DateTime<Utc>,
);

fn audit_entry(row: AuditRow) -> AuditEntry {
    let (id, actor, action, resource_type, resource_id, diff, created_at) = row;
    AuditEntry {
        id,
        actor,
        action,
        resource_type,
        resource_id,
        diff,
        created_at,
    }
}

fn found(found: bool, what: &str, id: Uuid) -> Result<(), GatewayError> {
    if found {
        Ok(())
    } else {
        Err(GatewayError::NotFound(format!("{what} {id} not found")))
    }
}

fn month_start(now: DateTime<Utc>) -> DateTime<Utc> {
    crate::policy::period_start_utc(crate::types::BudgetPeriod::Monthly, now)
}

#[async_trait]
impl AdminStore for PostgresStore {
    async fn update_virtual_key(
        &self,
        id: Uuid,
        patch: VirtualKeyPatch,
    ) -> Result<VirtualKeyRecord, GatewayError> {
        self.patch_key(id, patch).await
    }

    async fn rotate_virtual_key(
        &self,
        id: Uuid,
        key_prefix: String,
        key_hash: String,
        previous_expires_at: Option<DateTime<Utc>>,
    ) -> Result<VirtualKeyRecord, GatewayError> {
        self.rotate_key(id, key_prefix, key_hash, previous_expires_at)
            .await
    }

    async fn delete_virtual_key(&self, id: Uuid) -> Result<(), GatewayError> {
        self.delete_key(id).await
    }

    async fn delete_budget(&self, id: Uuid) -> Result<(), GatewayError> {
        self.delete_policy("DELETE FROM budgets WHERE id = $1", "budget", id)
            .await
    }

    async fn delete_shared_budget(&self, id: Uuid) -> Result<(), GatewayError> {
        let statement = "DELETE FROM shared_budgets WHERE id = $1";
        self.delete_policy(statement, "shared budget", id).await
    }

    async fn delete_kill_switch(&self, id: Uuid) -> Result<(), GatewayError> {
        let statement = "DELETE FROM kill_switches WHERE id = $1";
        self.delete_policy(statement, "kill switch", id).await
    }

    async fn key_usage(&self, now: DateTime<Utc>) -> Result<HashMap<Uuid, KeyUsage>, GatewayError> {
        let day = now - Duration::hours(24);
        let month = month_start(now);
        let query = sqlx::query_as::<_, (Uuid, f64, f64, i64, i64)>(
            "WITH spend AS ( \
               SELECT virtual_key_id, \
                      COALESCE(SUM(cost_usd) FILTER (WHERE created_at >= $1), 0) AS day_usd, \
                      COALESCE(SUM(cost_usd) FILTER (WHERE created_at >= $2), 0) AS month_usd \
               FROM spend_events \
               WHERE virtual_key_id IS NOT NULL AND created_at >= LEAST($1, $2) \
               GROUP BY virtual_key_id \
             ), rate AS ( \
               SELECT virtual_key_id, SUM(request_count)::BIGINT AS requests, \
                      SUM(token_count)::BIGINT AS tokens \
               FROM rate_limit_buckets \
               WHERE bucket_start >= date_trunc('second', clock_timestamp()) \
                                     - make_interval(secs => $3) \
               GROUP BY virtual_key_id \
             ) \
             SELECT virtual_key_id, COALESCE(day_usd, 0)::DOUBLE PRECISION, \
                    COALESCE(month_usd, 0)::DOUBLE PRECISION, \
                    COALESCE(requests, 0), COALESCE(tokens, 0) \
             FROM spend FULL JOIN rate USING (virtual_key_id)",
        )
        .bind(day)
        .bind(month)
        .bind(RATE_LIMIT_WINDOW_SECONDS as f64);
        // It adds up a month of turns.
        let rows = report(&self.pool, "key_usage", async |conn| {
            query.fetch_all(conn).await
        })
        .await?;
        Ok(rows
            .into_iter()
            .map(
                |(id, spend_24h_usd, spend_mtd_usd, current_rpm, current_tpm)| {
                    let usage = KeyUsage {
                        spend_24h_usd,
                        spend_mtd_usd,
                        current_rpm,
                        current_tpm,
                    };
                    (id, usage)
                },
            )
            .collect())
    }

    async fn budget_spend(
        &self,
        owner: BudgetOwner,
        since: DateTime<Utc>,
    ) -> Result<BudgetSpend, GatewayError> {
        let (debit, reserved) = match owner {
            BudgetOwner::VirtualKey(id) => (
                self.budget_debit_since(id, since).await?,
                reserved_usd(&self.pool, Some(id)).await?,
            ),
            BudgetOwner::Provider(provider) => (
                self.shared_debit_since(Some(provider), since).await?,
                match provider {
                    Provider::Anthropic => reserved_usd(&self.pool, None).await?,
                    _ => 0.0,
                },
            ),
            BudgetOwner::AllProviders => (
                self.shared_debit_since(None, since).await?,
                reserved_usd(&self.pool, None).await?,
            ),
        };
        let (key, provider) = match owner {
            BudgetOwner::VirtualKey(id) => (Some(id), None),
            BudgetOwner::Provider(provider) => (None, Some(provider)),
            BudgetOwner::AllProviders => (None, None),
        };
        let estimated = estimated_since(&self.pool, key, provider, since).await?;
        // A batch may settle, or a turn get its price, between these reads.
        Ok(BudgetSpend {
            spent_usd: (debit - reserved - estimated).max(0.0),
            estimated_usd: estimated,
            reserved_usd: reserved,
        })
    }

    async fn audit_log(&self, query: AuditQuery) -> Result<Vec<AuditEntry>, GatewayError> {
        let rows = sqlx::query_as::<_, AuditRow>(
            "SELECT id, actor, action, resource_type, resource_id, diff, created_at \
             FROM policy_audit_log \
             WHERE ($1::text IS NULL OR resource_type = $1) \
               AND ($2::text IS NULL OR resource_id = $2) \
               AND ($3::uuid IS NULL OR (created_at, id) < \
                    (SELECT created_at, id FROM policy_audit_log WHERE id = $3)) \
             ORDER BY created_at DESC, id DESC LIMIT $4",
        )
        .bind(query.resource_type)
        .bind(query.resource_id)
        .bind(query.before)
        .bind(query.limit.unwrap_or(100).clamp(1, 1000))
        .fetch_all(&self.pool)
        .await
        .map_err(|err| map_sqlx_err("audit_log", err))?;
        Ok(rows.into_iter().map(audit_entry).collect())
    }
}

#[async_trait]
impl AdminStore for MemoryStore {
    async fn update_virtual_key(
        &self,
        id: Uuid,
        patch: VirtualKeyPatch,
    ) -> Result<VirtualKeyRecord, GatewayError> {
        fn set<T>(field: &mut T, value: Option<T>) {
            if let Some(value) = value {
                *field = value;
            }
        }
        let mut state = self.state.write().await;
        let key = state
            .virtual_keys
            .get_mut(&id)
            .ok_or_else(|| key_not_found(id))?;
        set(&mut key.description, patch.description);
        set(&mut key.tags, patch.tags);
        set(&mut key.workload, patch.workload);
        set(&mut key.owner, patch.owner);
        set(&mut key.allowed_providers, patch.allowed_providers);
        set(&mut key.allowed_models, patch.allowed_models);
        set(&mut key.rpm_limit, patch.rpm_limit);
        set(&mut key.tpm_limit, patch.tpm_limit);
        set(&mut key.expires_at, patch.expires_at);
        Ok(key.clone())
    }

    async fn rotate_virtual_key(
        &self,
        id: Uuid,
        key_prefix: String,
        key_hash: String,
        previous_expires_at: Option<DateTime<Utc>>,
    ) -> Result<VirtualKeyRecord, GatewayError> {
        let mut state = self.state.write().await;
        let key = state
            .virtual_keys
            .get_mut(&id)
            .ok_or_else(|| key_not_found(id))?;
        let previous = std::mem::replace(&mut key.key_hash, key_hash);
        key.key_prefix = key_prefix;
        key.previous_key_hash = previous_expires_at.map(|_| previous);
        key.previous_key_expires_at = previous_expires_at;
        key.rotated_at = Some(Utc::now());
        Ok(key.clone())
    }

    async fn delete_virtual_key(&self, id: Uuid) -> Result<(), GatewayError> {
        let mut state = self.state.write().await;
        let removed = state.virtual_keys.remove(&id);
        removed.ok_or_else(|| key_not_found(id))?;
        state.budgets.retain(|(key, _), _| *key != id);
        Ok(())
    }

    async fn delete_budget(&self, id: Uuid) -> Result<(), GatewayError> {
        let budgets = &mut self.state.write().await.budgets;
        let before = budgets.len();
        budgets.retain(|_, budget| budget.id != id);
        found(budgets.len() < before, "budget", id)
    }

    async fn delete_shared_budget(&self, id: Uuid) -> Result<(), GatewayError> {
        let budgets = &mut self.state.write().await.shared_budgets;
        let before = budgets.len();
        budgets.retain(|budget| budget.id != id);
        found(budgets.len() < before, "shared budget", id)
    }

    async fn delete_kill_switch(&self, id: Uuid) -> Result<(), GatewayError> {
        let switches = &mut self.state.write().await.kill_switches;
        let before = switches.len();
        switches.retain(|_, switch| switch.id != id);
        found(switches.len() < before, "kill switch", id)
    }

    async fn key_usage(&self, now: DateTime<Utc>) -> Result<HashMap<Uuid, KeyUsage>, GatewayError> {
        let (day, month) = (now - Duration::hours(24), month_start(now));
        let state = self.state.read().await;
        let mut usage = HashMap::<Uuid, KeyUsage>::new();
        for event in &state.spend_events {
            let Some(id) = event.virtual_key_id else {
                continue;
            };
            let entry = usage.entry(id).or_default();
            if event.created_at >= day {
                entry.spend_24h_usd += event.cost_usd;
            }
            if event.created_at >= month {
                entry.spend_mtd_usd += event.cost_usd;
            }
        }
        for id in state.virtual_keys.keys() {
            let used = state.rate_usage(*id, now);
            let entry = usage.entry(*id).or_default();
            entry.current_rpm = used.requests;
            entry.current_tpm = used.tokens;
        }
        Ok(usage)
    }

    /// Batches need PostgreSQL, so nothing is ever reserved here.
    async fn budget_spend(
        &self,
        owner: BudgetOwner,
        since: DateTime<Utc>,
    ) -> Result<BudgetSpend, GatewayError> {
        let is_counted = |event: &&SpendEventRecord| {
            event.created_at >= since
                && match owner {
                    BudgetOwner::VirtualKey(id) => event.virtual_key_id == Some(id),
                    BudgetOwner::Provider(provider) => {
                        event.billing_mode == BillingMode::Api && event.provider == provider.into()
                    }
                    BudgetOwner::AllProviders => event.billing_mode == BillingMode::Api,
                }
        };
        let state = self.state.read().await;
        let events = state.spend_events.iter().filter(is_counted);
        Ok(
            events.fold(BudgetSpend::default(), |sum, event| BudgetSpend {
                spent_usd: sum.spent_usd + event.cost_usd,
                estimated_usd: sum.estimated_usd + event.budget_usd() - event.cost_usd,
                reserved_usd: 0.0,
            }),
        )
    }

    async fn audit_log(&self, _query: AuditQuery) -> Result<Vec<AuditEntry>, GatewayError> {
        Err(GatewayError::Config(
            "the audit log needs PostgreSQL".to_owned(),
        ))
    }
}
