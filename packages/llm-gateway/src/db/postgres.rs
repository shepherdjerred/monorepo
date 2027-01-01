use super::aliases::{self, ALIAS_COLUMNS, row_to_alias};
use super::keys::new_key;
use super::report_pool;
use super::traces::query_traces_pg;
use super::{PostgresStore, column, map_sqlx_err};
use crate::db_ledger::{insert_spend_event, unpriced_request_count_sql, upsert_trace_archive};
use crate::db_usage::{SessionUsageQuery, SessionUsageSummary, summarize_session_usage_pg};
use crate::types::{
    BudgetPeriod, BudgetPolicy, CreateVirtualKeyInput, GatewayError, GatewayStore, KeepSaved,
    KillSwitch, KillSwitchScope, ModelAlias, Provider, ProviderPriority, QuotaSnapshot,
    QuotaWindow, RecordedProvider, SpendEventRecord, SpendSummaryRow, TraceArchiveRow, TraceQuery,
    VirtualKeyRecord, prefer_incoming_quota_plan,
};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use sqlx::postgres::PgRow;
use sqlx::{AssertSqlSafe, Row};
use std::collections::BTreeMap;
use uuid::Uuid;

fn row_to_budget(row: &PgRow) -> Result<BudgetPolicy, GatewayError> {
    let period: String = column(row, "period")?;
    Ok(BudgetPolicy {
        id: column(row, "id")?,
        virtual_key_id: column(row, "virtual_key_id")?,
        period: BudgetPeriod::parse(&period)?,
        soft_limit_usd: column(row, "soft_limit_usd")?,
        hard_limit_usd: column(row, "hard_limit_usd")?,
        created_at: column(row, "created_at")?,
        updated_at: column(row, "updated_at")?,
    })
}

fn row_to_kill_switch(row: &PgRow) -> Result<KillSwitch, GatewayError> {
    let scope: String = column(row, "scope")?;
    Ok(KillSwitch {
        id: column(row, "id")?,
        scope: KillSwitchScope::parse(&scope)?,
        target: column(row, "target")?,
        reason: column(row, "reason")?,
        active: column(row, "active")?,
        updated_at: column(row, "updated_at")?,
    })
}

fn group_quota_rows(rows: Vec<PgRow>) -> Result<Vec<QuotaSnapshot>, GatewayError> {
    let mut grouped: BTreeMap<(String, String), QuotaSnapshot> = BTreeMap::new();
    let mut plan_at: BTreeMap<(String, String), DateTime<Utc>> = BTreeMap::new();
    for row in rows {
        let provider_raw: String = column(&row, "provider")?;
        let account_key: String = column(&row, "account_key")?;
        let updated_at: DateTime<Utc> = column(&row, "updated_at")?;
        let window = QuotaWindow {
            window_id: column(&row, "window_id")?,
            window_label: column(&row, "window_label")?,
            window_kind: column(&row, "window_kind")?,
            used_percent: column(&row, "used_percent")?,
            resets_at: column(&row, "resets_at")?,
        };
        let source_cli: String = column(&row, "source_cli")?;
        let host: String = column(&row, "host")?;
        let plan_tier: Option<String> = column(&row, "plan_tier")?;
        let credits_balance: Option<String> = column(&row, "credits_balance")?;

        let key = (provider_raw.clone(), account_key.clone());
        match grouped.get_mut(&key) {
            Some(existing) => {
                if updated_at > existing.captured_at {
                    existing.captured_at = updated_at;
                }
                let current_plan_at = plan_at.get(&key).copied().unwrap_or(existing.captured_at);
                if prefer_incoming_quota_plan(
                    &existing.source_cli,
                    current_plan_at,
                    &source_cli,
                    updated_at,
                ) {
                    existing.source_cli = source_cli;
                    existing.host = host;
                    existing.plan_tier = plan_tier;
                    existing.credits_balance = credits_balance;
                    plan_at.insert(key.clone(), updated_at);
                }
                existing.windows.push(window);
            }
            None => {
                plan_at.insert(key.clone(), updated_at);
                grouped.insert(
                    key,
                    QuotaSnapshot {
                        provider: RecordedProvider::parse(&provider_raw)?,
                        account_key,
                        source_cli,
                        host,
                        plan_tier,
                        credits_balance,
                        windows: vec![window],
                        captured_at: updated_at,
                    },
                );
            }
        }
    }
    Ok(grouped.into_values().collect())
}

#[async_trait]
impl GatewayStore for PostgresStore {
    async fn health_check(&self) -> Result<(), GatewayError> {
        sqlx::query("SELECT 1")
            .execute(&self.pool)
            .await
            .map_err(|err| map_sqlx_err("health_check", err))?;
        Ok(())
    }

    async fn find_virtual_key_by_hash(
        &self,
        key_hash: &str,
    ) -> Result<Option<VirtualKeyRecord>, GatewayError> {
        self.find_key(key_hash).await
    }

    async fn list_virtual_keys(&self) -> Result<Vec<VirtualKeyRecord>, GatewayError> {
        self.list_keys().await
    }

    async fn create_virtual_key(
        &self,
        input: CreateVirtualKeyInput,
        key_prefix: String,
        key_hash: String,
    ) -> Result<VirtualKeyRecord, GatewayError> {
        self.insert_key(new_key(input, key_prefix, key_hash)).await
    }

    async fn set_virtual_key_enabled(&self, id: Uuid, enabled: bool) -> Result<(), GatewayError> {
        self.set_key_enabled(id, enabled).await
    }

    async fn touch_virtual_key(&self, id: Uuid) -> Result<(), GatewayError> {
        self.touch_key(id).await
    }

    async fn list_budgets(&self, key_id: Option<Uuid>) -> Result<Vec<BudgetPolicy>, GatewayError> {
        let rows = match key_id {
            Some(id) => sqlx::query(
                "SELECT id, virtual_key_id, period, soft_limit_usd, hard_limit_usd, \
                 created_at, updated_at \
                 FROM budgets WHERE virtual_key_id = $1 ORDER BY created_at DESC",
            )
            .bind(id)
            .fetch_all(&self.pool)
            .await
            .map_err(|err| map_sqlx_err("list_budgets", err))?,
            None => sqlx::query(
                "SELECT id, virtual_key_id, period, soft_limit_usd, hard_limit_usd, \
                 created_at, updated_at \
                 FROM budgets ORDER BY created_at DESC",
            )
            .fetch_all(&self.pool)
            .await
            .map_err(|err| map_sqlx_err("list_budgets", err))?,
        };

        rows.iter().map(row_to_budget).collect()
    }

    async fn upsert_budget(
        &self,
        key_id: Uuid,
        period: BudgetPeriod,
        soft_limit_usd: Option<f64>,
        hard_limit_usd: f64,
    ) -> Result<BudgetPolicy, GatewayError> {
        let mut tx = self.policy_change().await?;
        let id = Uuid::new_v4();
        let now = Utc::now();

        let row = sqlx::query(
            "INSERT INTO budgets \
             (id, virtual_key_id, period, soft_limit_usd, hard_limit_usd, created_at, updated_at) \
             VALUES ($1, $2, $3, $4, $5, $6, $6) \
             ON CONFLICT (virtual_key_id, period) DO UPDATE \
             SET soft_limit_usd = EXCLUDED.soft_limit_usd, \
                 hard_limit_usd = EXCLUDED.hard_limit_usd, \
                 updated_at = EXCLUDED.updated_at \
             RETURNING id, virtual_key_id, period, soft_limit_usd, hard_limit_usd, \
             created_at, updated_at",
        )
        .bind(id)
        .bind(key_id)
        .bind(period.as_str())
        .bind(soft_limit_usd)
        .bind(hard_limit_usd)
        .bind(now)
        .fetch_one(&mut *tx)
        .await
        .map_err(|err| map_sqlx_err("upsert_budget", err))?;
        tx.commit()
            .await
            .map_err(|err| map_sqlx_err("upsert_budget", err))?;

        row_to_budget(&row)
    }

    async fn spend_since(&self, key_id: Uuid, since: DateTime<Utc>) -> Result<f64, GatewayError> {
        let row = sqlx::query(
            "SELECT COALESCE(SUM(cost_usd), 0.0)::DOUBLE PRECISION AS total \
             FROM spend_events WHERE virtual_key_id = $1 AND created_at >= $2",
        )
        .bind(key_id)
        .bind(since)
        .fetch_one(&self.pool)
        .await
        .map_err(|err| map_sqlx_err("spend_since", err))?;

        row.try_get("total")
            .map_err(|err| GatewayError::Storage(format!("decode spend total: {err}")))
    }

    async fn budget_debit_since(
        &self,
        key_id: Uuid,
        since: DateTime<Utc>,
    ) -> Result<f64, GatewayError> {
        crate::anthropic_batch::ledger::budget_debit_since(&self.pool, key_id, since).await
    }

    async fn record_spend(&self, event: SpendEventRecord) -> Result<(), GatewayError> {
        insert_spend_event(&event)
            .execute(&self.pool)
            .await
            .map_err(|err| map_sqlx_err("record_spend", err))?;

        Ok(())
    }

    async fn summarize_spend(
        &self,
        since: DateTime<Utc>,
    ) -> Result<Vec<SpendSummaryRow>, GatewayError> {
        let query = sqlx::query(concat!(
            "SELECT caller, provider, billing_mode, \
             COALESCE(SUM(cost_usd), 0.0)::DOUBLE PRECISION AS total_cost_usd, \
             COALESCE(SUM(input_tokens), 0)::BIGINT AS total_input_tokens, \
             COALESCE(SUM(output_tokens), 0)::BIGINT AS total_output_tokens, \
             COUNT(*)::BIGINT AS request_count, ",
            unpriced_request_count_sql!(),
            " FROM counted_spend \
             WHERE created_at >= $1 \
             GROUP BY caller, provider, billing_mode \
             ORDER BY total_cost_usd DESC",
        ))
        .bind(since);
        let rows = report_pool::report(&self.pool, "summarize_spend", async |conn| {
            query.fetch_all(conn).await
        })
        .await?;

        rows.iter()
            .map(|row| {
                Ok(SpendSummaryRow {
                    caller: column(row, "caller")?,
                    provider: column(row, "provider")?,
                    billing_mode: column(row, "billing_mode")?,
                    total_cost_usd: column(row, "total_cost_usd")?,
                    total_input_tokens: column(row, "total_input_tokens")?,
                    total_output_tokens: column(row, "total_output_tokens")?,
                    request_count: column(row, "request_count")?,
                    unpriced_request_count: column(row, "unpriced_request_count")?,
                })
            })
            .collect()
    }

    async fn summarize_session_usage(
        &self,
        query: SessionUsageQuery,
    ) -> Result<Vec<SessionUsageSummary>, GatewayError> {
        summarize_session_usage_pg(&self.pool, query).await
    }

    async fn list_aliases(&self) -> Result<Vec<ModelAlias>, GatewayError> {
        let rows = sqlx::query(AssertSqlSafe(format!(
            "SELECT {ALIAS_COLUMNS} FROM model_aliases ORDER BY alias ASC"
        )))
        .fetch_all(&self.pool)
        .await
        .map_err(|err| map_sqlx_err("list_aliases", err))?;

        rows.iter().map(row_to_alias).collect()
    }

    async fn update_alias(
        &self,
        alias: ModelAlias,
        keep: KeepSaved,
    ) -> Result<ModelAlias, GatewayError> {
        let mut tx = self.policy_change().await?;
        let saved = aliases::save(&mut tx, alias, keep).await?;
        tx.commit()
            .await
            .map_err(|err| map_sqlx_err("update_alias", err))?;
        Ok(saved)
    }

    async fn delete_alias(&self, alias: &str) -> Result<(), GatewayError> {
        let mut tx = self.policy_change().await?;
        let result = sqlx::query("DELETE FROM model_aliases WHERE alias = $1")
            .bind(alias)
            .execute(&mut *tx)
            .await
            .map_err(|err| map_sqlx_err("delete_alias", err))?;

        if result.rows_affected() == 0 {
            return Err(GatewayError::NotFound(format!("alias '{alias}' not found")));
        }
        tx.commit()
            .await
            .map_err(|err| map_sqlx_err("delete_alias", err))
    }

    async fn list_kill_switches(&self) -> Result<Vec<KillSwitch>, GatewayError> {
        let rows = sqlx::query(
            "SELECT id, scope, target, reason, active, updated_at \
             FROM kill_switches ORDER BY updated_at DESC",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(|err| map_sqlx_err("list_kill_switches", err))?;

        rows.iter().map(row_to_kill_switch).collect()
    }

    async fn upsert_kill_switch(
        &self,
        scope: KillSwitchScope,
        target: String,
        reason: String,
        active: bool,
    ) -> Result<KillSwitch, GatewayError> {
        let mut tx = self.policy_change().await?;
        let now = Utc::now();

        let row = sqlx::query(
            "INSERT INTO kill_switches (id, scope, target, reason, active, updated_at) \
             VALUES ($1, $2, $3, $4, $5, $6) \
             ON CONFLICT (scope, target) DO UPDATE \
             SET reason = EXCLUDED.reason, \
                 active = EXCLUDED.active, \
                 updated_at = EXCLUDED.updated_at \
             RETURNING id, scope, target, reason, active, updated_at",
        )
        .bind(Uuid::new_v4())
        .bind(scope.as_str())
        .bind(target)
        .bind(reason)
        .bind(active)
        .bind(now)
        .fetch_one(&mut *tx)
        .await
        .map_err(|err| map_sqlx_err("upsert_kill_switch", err))?;
        tx.commit()
            .await
            .map_err(|err| map_sqlx_err("upsert_kill_switch", err))?;

        row_to_kill_switch(&row)
    }

    async fn upsert_quota_snapshot(&self, snapshot: QuotaSnapshot) -> Result<(), GatewayError> {
        crate::db_ledger::upsert_pg_quota_snapshot(&self.pool, snapshot).await
    }

    async fn list_quotas(&self) -> Result<Vec<QuotaSnapshot>, GatewayError> {
        let rows = sqlx::query(
            "SELECT provider, account_key, window_id, window_label, window_kind, used_percent, \
             resets_at, plan_tier, credits_balance, source_cli, host, updated_at \
             FROM subscription_quotas ORDER BY provider ASC, account_key ASC, window_id ASC",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(|err| map_sqlx_err("list_quotas", err))?;

        group_quota_rows(rows)
    }

    async fn list_priorities(&self) -> Result<Vec<ProviderPriority>, GatewayError> {
        let rows = sqlx::query(
            "SELECT provider, priority, updated_at \
             FROM provider_priorities ORDER BY priority ASC, provider ASC",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(|err| map_sqlx_err("list_priorities", err))?;

        rows.iter()
            .map(|row| {
                let provider_raw: String = column(row, "provider")?;
                Ok(ProviderPriority {
                    provider: RecordedProvider::parse(&provider_raw)?,
                    priority: column(row, "priority")?,
                    updated_at: column(row, "updated_at")?,
                })
            })
            .collect()
    }

    async fn set_priority(&self, provider: Provider, priority: i32) -> Result<(), GatewayError> {
        let mut tx = self.policy_change().await?;
        let now = Utc::now();
        sqlx::query(
            "INSERT INTO provider_priorities (provider, priority, updated_at) \
             VALUES ($1, $2, $3) \
             ON CONFLICT (provider) DO UPDATE \
             SET priority = EXCLUDED.priority, updated_at = EXCLUDED.updated_at",
        )
        .bind(provider.as_str())
        .bind(priority)
        .bind(now)
        .execute(&mut *tx)
        .await
        .map_err(|err| map_sqlx_err("set_priority", err))?;
        tx.commit()
            .await
            .map_err(|err| map_sqlx_err("set_priority", err))?;
        Ok(())
    }

    async fn record_trace_archive(&self, row: TraceArchiveRow) -> Result<(), GatewayError> {
        upsert_trace_archive(&row)
            .execute(&self.pool)
            .await
            .map_err(|err| map_sqlx_err("record_trace_archive", err))?;

        Ok(())
    }

    async fn query_traces(&self, query: TraceQuery) -> Result<Vec<TraceArchiveRow>, GatewayError> {
        query_traces_pg(&self.pool, query).await
    }
}
