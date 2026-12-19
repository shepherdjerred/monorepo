use crate::types::{
    BillingMode, BudgetPeriod, BudgetPolicy, CreateVirtualKeyInput, GatewayError, GatewayStore,
    KillSwitch, KillSwitchScope, ModelAlias, Provider, ProviderPriority, QuotaSnapshot,
    QuotaWindow, SpendEventRecord, SpendSummaryRow, TraceArchiveRow, TraceQuery, VirtualKeyRecord,
    prefer_incoming_quota_plan,
};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use sqlx::migrate::{Migration, MigrationSource, MigrationType, Migrator};
use sqlx::postgres::{PgPoolOptions, PgRow};
use sqlx::types::Json;
use sqlx::{PgPool, Postgres, QueryBuilder, Row};
use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap};
use std::future::Future;
use std::pin::Pin;
use tokio::sync::RwLock;
use uuid::Uuid;

/// PostgreSQL-backed implementation of [`GatewayStore`] using runtime `sqlx` queries.
#[derive(Debug, Clone)]
pub struct PostgresStore {
    pool: PgPool,
}

impl PostgresStore {
    /// Wrap an existing `PgPool`.
    #[must_use]
    pub const fn new(pool: PgPool) -> Self {
        Self { pool }
    }

    /// Connect to PostgreSQL and run embedded schema migrations.
    pub async fn connect_and_migrate(database_url: &str) -> Result<Self, GatewayError> {
        let pool = PgPoolOptions::new()
            .max_connections(16)
            .connect(database_url)
            .await
            .map_err(|err| GatewayError::Storage(format!("postgres connect failed: {err}")))?;

        let migrator = Migrator::new(EmbeddedMigrations).await.map_err(|err| {
            GatewayError::Storage(format!("postgres migrator init failed: {err}"))
        })?;
        migrator
            .run(&pool)
            .await
            .map_err(|err| GatewayError::Storage(format!("postgres migration failed: {err}")))?;

        Ok(Self { pool })
    }

    /// Access the underlying connection pool.
    #[must_use]
    pub const fn pool(&self) -> &PgPool {
        &self.pool
    }
}

#[derive(Debug)]
struct EmbeddedMigrations;

impl MigrationSource<'static> for EmbeddedMigrations {
    fn resolve(
        self,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<Vec<Migration>, Box<dyn std::error::Error + Send + Sync>>>
                + Send,
        >,
    > {
        Box::pin(async move {
            Ok(vec![Migration::new(
                1,
                Cow::Borrowed("init"),
                MigrationType::Simple,
                Cow::Borrowed(include_str!("../migrations/0001_init.sql")),
                false,
            )])
        })
    }
}

fn map_sqlx_err(context: &str, err: sqlx::Error) -> GatewayError {
    if let sqlx::Error::Database(ref db_err) = err {
        if db_err.code().as_deref() == Some("23505") {
            return GatewayError::BadRequest(format!("{context}: duplicate record: {db_err}"));
        }
        if db_err.code().as_deref() == Some("23503") {
            return GatewayError::NotFound(format!(
                "{context}: referenced record missing: {db_err}"
            ));
        }
    }
    GatewayError::Storage(format!("{context}: {err}"))
}

fn parse_billing_mode(raw: &str) -> Result<BillingMode, GatewayError> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "api" => Ok(BillingMode::Api),
        "subscription" => Ok(BillingMode::Subscription),
        other => Err(GatewayError::Storage(format!(
            "invalid billing_mode in storage: {other}"
        ))),
    }
}

fn u64_to_i64(val: u64) -> i64 {
    i64::try_from(val).unwrap_or(i64::MAX)
}

fn row_to_virtual_key(row: &PgRow) -> Result<VirtualKeyRecord, GatewayError> {
    let allowed_providers: Json<Vec<String>> = row
        .try_get("allowed_providers")
        .map_err(|err| GatewayError::Storage(format!("decode allowed_providers: {err}")))?;
    let allowed_models: Json<Vec<String>> = row
        .try_get("allowed_models")
        .map_err(|err| GatewayError::Storage(format!("decode allowed_models: {err}")))?;

    Ok(VirtualKeyRecord {
        id: row
            .try_get("id")
            .map_err(|err| GatewayError::Storage(format!("decode id: {err}")))?,
        name: row
            .try_get("name")
            .map_err(|err| GatewayError::Storage(format!("decode name: {err}")))?,
        key_prefix: row
            .try_get("key_prefix")
            .map_err(|err| GatewayError::Storage(format!("decode key_prefix: {err}")))?,
        key_hash: row
            .try_get("key_hash")
            .map_err(|err| GatewayError::Storage(format!("decode key_hash: {err}")))?,
        workload: row
            .try_get("workload")
            .map_err(|err| GatewayError::Storage(format!("decode workload: {err}")))?,
        owner: row
            .try_get("owner")
            .map_err(|err| GatewayError::Storage(format!("decode owner: {err}")))?,
        allowed_providers: allowed_providers.0,
        allowed_models: allowed_models.0,
        rpm_limit: row
            .try_get("rpm_limit")
            .map_err(|err| GatewayError::Storage(format!("decode rpm_limit: {err}")))?,
        tpm_limit: row
            .try_get("tpm_limit")
            .map_err(|err| GatewayError::Storage(format!("decode tpm_limit: {err}")))?,
        enabled: row
            .try_get("enabled")
            .map_err(|err| GatewayError::Storage(format!("decode enabled: {err}")))?,
        created_at: row
            .try_get("created_at")
            .map_err(|err| GatewayError::Storage(format!("decode created_at: {err}")))?,
        revoked_at: row
            .try_get("revoked_at")
            .map_err(|err| GatewayError::Storage(format!("decode revoked_at: {err}")))?,
    })
}

fn row_to_budget(row: &PgRow) -> Result<BudgetPolicy, GatewayError> {
    let period_raw: String = row
        .try_get("period")
        .map_err(|err| GatewayError::Storage(format!("decode period: {err}")))?;
    Ok(BudgetPolicy {
        id: row
            .try_get("id")
            .map_err(|err| GatewayError::Storage(format!("decode id: {err}")))?,
        virtual_key_id: row
            .try_get("virtual_key_id")
            .map_err(|err| GatewayError::Storage(format!("decode virtual_key_id: {err}")))?,
        period: BudgetPeriod::parse(&period_raw)?,
        soft_limit_usd: row
            .try_get("soft_limit_usd")
            .map_err(|err| GatewayError::Storage(format!("decode soft_limit_usd: {err}")))?,
        hard_limit_usd: row
            .try_get("hard_limit_usd")
            .map_err(|err| GatewayError::Storage(format!("decode hard_limit_usd: {err}")))?,
        created_at: row
            .try_get("created_at")
            .map_err(|err| GatewayError::Storage(format!("decode created_at: {err}")))?,
        updated_at: row
            .try_get("updated_at")
            .map_err(|err| GatewayError::Storage(format!("decode updated_at: {err}")))?,
    })
}

fn row_to_alias(row: &PgRow) -> Result<ModelAlias, GatewayError> {
    let target_provider_raw: String = row
        .try_get("target_provider")
        .map_err(|err| GatewayError::Storage(format!("decode target_provider: {err}")))?;
    let fallback_provider_raw: Option<String> = row
        .try_get("fallback_provider")
        .map_err(|err| GatewayError::Storage(format!("decode fallback_provider: {err}")))?;

    Ok(ModelAlias {
        alias: row
            .try_get("alias")
            .map_err(|err| GatewayError::Storage(format!("decode alias: {err}")))?,
        target_provider: Provider::parse(&target_provider_raw)?,
        target_model: row
            .try_get("target_model")
            .map_err(|err| GatewayError::Storage(format!("decode target_model: {err}")))?,
        fallback_provider: fallback_provider_raw
            .as_deref()
            .map(Provider::parse)
            .transpose()?,
        fallback_model: row
            .try_get("fallback_model")
            .map_err(|err| GatewayError::Storage(format!("decode fallback_model: {err}")))?,
        enabled: row
            .try_get("enabled")
            .map_err(|err| GatewayError::Storage(format!("decode enabled: {err}")))?,
        updated_at: row
            .try_get("updated_at")
            .map_err(|err| GatewayError::Storage(format!("decode updated_at: {err}")))?,
    })
}

fn row_to_kill_switch(row: &PgRow) -> Result<KillSwitch, GatewayError> {
    let scope_raw: String = row
        .try_get("scope")
        .map_err(|err| GatewayError::Storage(format!("decode scope: {err}")))?;
    Ok(KillSwitch {
        id: row
            .try_get("id")
            .map_err(|err| GatewayError::Storage(format!("decode id: {err}")))?,
        scope: KillSwitchScope::parse(&scope_raw)?,
        target: row
            .try_get("target")
            .map_err(|err| GatewayError::Storage(format!("decode target: {err}")))?,
        reason: row
            .try_get("reason")
            .map_err(|err| GatewayError::Storage(format!("decode reason: {err}")))?,
        active: row
            .try_get("active")
            .map_err(|err| GatewayError::Storage(format!("decode active: {err}")))?,
        updated_at: row
            .try_get("updated_at")
            .map_err(|err| GatewayError::Storage(format!("decode updated_at: {err}")))?,
    })
}

fn row_to_trace(row: &PgRow) -> Result<TraceArchiveRow, GatewayError> {
    let billing_mode_raw: String = row
        .try_get("billing_mode")
        .map_err(|err| GatewayError::Storage(format!("decode billing_mode: {err}")))?;
    let provider_raw: String = row
        .try_get("provider")
        .map_err(|err| GatewayError::Storage(format!("decode provider: {err}")))?;

    Ok(TraceArchiveRow {
        trace_id: row
            .try_get("trace_id")
            .map_err(|err| GatewayError::Storage(format!("decode trace_id: {err}")))?,
        span_id: row
            .try_get("span_id")
            .map_err(|err| GatewayError::Storage(format!("decode span_id: {err}")))?,
        parent_span_id: row
            .try_get("parent_span_id")
            .map_err(|err| GatewayError::Storage(format!("decode parent_span_id: {err}")))?,
        billing_mode: parse_billing_mode(&billing_mode_raw)?,
        provider: Provider::parse(&provider_raw)?,
        model: row
            .try_get("model")
            .map_err(|err| GatewayError::Storage(format!("decode model: {err}")))?,
        caller: row
            .try_get("caller")
            .map_err(|err| GatewayError::Storage(format!("decode caller: {err}")))?,
        host: row
            .try_get("host")
            .map_err(|err| GatewayError::Storage(format!("decode host: {err}")))?,
        session_id: row
            .try_get("session_id")
            .map_err(|err| GatewayError::Storage(format!("decode session_id: {err}")))?,
        subject_kind: row
            .try_get("subject_kind")
            .map_err(|err| GatewayError::Storage(format!("decode subject_kind: {err}")))?,
        subject_id: row
            .try_get("subject_id")
            .map_err(|err| GatewayError::Storage(format!("decode subject_id: {err}")))?,
        archive_bucket: row
            .try_get("archive_bucket")
            .map_err(|err| GatewayError::Storage(format!("decode archive_bucket: {err}")))?,
        archive_key: row
            .try_get("archive_key")
            .map_err(|err| GatewayError::Storage(format!("decode archive_key: {err}")))?,
        sha256: row
            .try_get("sha256")
            .map_err(|err| GatewayError::Storage(format!("decode sha256: {err}")))?,
        compressed_bytes: row
            .try_get("compressed_bytes")
            .map_err(|err| GatewayError::Storage(format!("decode compressed_bytes: {err}")))?,
        uncompressed_bytes: row
            .try_get("uncompressed_bytes")
            .map_err(|err| GatewayError::Storage(format!("decode uncompressed_bytes: {err}")))?,
        input_tokens: row
            .try_get("input_tokens")
            .map_err(|err| GatewayError::Storage(format!("decode input_tokens: {err}")))?,
        output_tokens: row
            .try_get("output_tokens")
            .map_err(|err| GatewayError::Storage(format!("decode output_tokens: {err}")))?,
        cost_usd: row
            .try_get("cost_usd")
            .map_err(|err| GatewayError::Storage(format!("decode cost_usd: {err}")))?,
        status_code: row
            .try_get("status_code")
            .map_err(|err| GatewayError::Storage(format!("decode status_code: {err}")))?,
        started_at: row
            .try_get("started_at")
            .map_err(|err| GatewayError::Storage(format!("decode started_at: {err}")))?,
    })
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
        let row = sqlx::query(
            "SELECT id, name, key_prefix, key_hash, workload, owner, allowed_providers, \
             allowed_models, rpm_limit, tpm_limit, enabled, created_at, revoked_at \
             FROM virtual_keys WHERE key_hash = $1",
        )
        .bind(key_hash)
        .fetch_optional(&self.pool)
        .await
        .map_err(|err| map_sqlx_err("find_virtual_key_by_hash", err))?;

        row.as_ref().map(row_to_virtual_key).transpose()
    }

    async fn list_virtual_keys(&self) -> Result<Vec<VirtualKeyRecord>, GatewayError> {
        let rows = sqlx::query(
            "SELECT id, name, key_prefix, key_hash, workload, owner, allowed_providers, \
             allowed_models, rpm_limit, tpm_limit, enabled, created_at, revoked_at \
             FROM virtual_keys ORDER BY created_at DESC",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(|err| map_sqlx_err("list_virtual_keys", err))?;

        rows.iter().map(row_to_virtual_key).collect()
    }

    async fn create_virtual_key(
        &self,
        input: CreateVirtualKeyInput,
        key_prefix: String,
        key_hash: String,
    ) -> Result<VirtualKeyRecord, GatewayError> {
        let id = Uuid::new_v4();
        let now = Utc::now();

        let row = sqlx::query(
            "INSERT INTO virtual_keys \
             (id, name, key_prefix, key_hash, workload, owner, allowed_providers, allowed_models, \
              rpm_limit, tpm_limit, enabled, created_at, revoked_at) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, TRUE, $11, NULL) \
             RETURNING id, name, key_prefix, key_hash, workload, owner, allowed_providers, \
             allowed_models, rpm_limit, tpm_limit, enabled, created_at, revoked_at",
        )
        .bind(id)
        .bind(input.name)
        .bind(key_prefix)
        .bind(key_hash)
        .bind(input.workload)
        .bind(input.owner)
        .bind(Json(input.allowed_providers))
        .bind(Json(input.allowed_models))
        .bind(input.rpm_limit)
        .bind(input.tpm_limit)
        .bind(now)
        .fetch_one(&self.pool)
        .await
        .map_err(|err| map_sqlx_err("create_virtual_key", err))?;

        row_to_virtual_key(&row)
    }

    async fn set_virtual_key_enabled(&self, id: Uuid, enabled: bool) -> Result<(), GatewayError> {
        let result = sqlx::query(
            "UPDATE virtual_keys \
             SET enabled = $2, \
                 revoked_at = CASE WHEN $2 THEN NULL ELSE COALESCE(revoked_at, NOW()) END \
             WHERE id = $1",
        )
        .bind(id)
        .bind(enabled)
        .execute(&self.pool)
        .await
        .map_err(|err| map_sqlx_err("set_virtual_key_enabled", err))?;

        if result.rows_affected() == 0 {
            return Err(GatewayError::NotFound(format!(
                "virtual key {id} not found"
            )));
        }
        Ok(())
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
        .fetch_one(&self.pool)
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

    async fn record_spend(&self, event: SpendEventRecord) -> Result<(), GatewayError> {
        sqlx::query(
            "INSERT INTO spend_events \
             (id, virtual_key_id, caller, host, billing_mode, provider, model, \
              input_tokens, cached_input_tokens, cache_read_tokens, cache_write_tokens, \
              output_tokens, reasoning_tokens, cost_usd, status_code, duration_ms, created_at) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)",
        )
        .bind(event.id)
        .bind(event.virtual_key_id)
        .bind(event.caller)
        .bind(event.host)
        .bind(event.billing_mode.as_str())
        .bind(event.provider.as_str())
        .bind(event.model)
        .bind(u64_to_i64(event.usage.input_tokens))
        .bind(u64_to_i64(event.usage.cached_input_tokens))
        .bind(u64_to_i64(event.usage.cache_read_tokens))
        .bind(u64_to_i64(event.usage.cache_write_tokens))
        .bind(u64_to_i64(event.usage.output_tokens))
        .bind(u64_to_i64(event.usage.reasoning_tokens))
        .bind(event.cost_usd)
        .bind(i32::from(event.status_code))
        .bind(u64_to_i64(event.duration_ms))
        .bind(event.created_at)
        .execute(&self.pool)
        .await
        .map_err(|err| map_sqlx_err("record_spend", err))?;

        Ok(())
    }

    async fn summarize_spend(
        &self,
        since: DateTime<Utc>,
    ) -> Result<Vec<SpendSummaryRow>, GatewayError> {
        let rows = sqlx::query(
            "SELECT caller, provider, billing_mode, \
             COALESCE(SUM(cost_usd), 0.0)::DOUBLE PRECISION AS total_cost_usd, \
             COALESCE(SUM(input_tokens), 0)::BIGINT AS total_input_tokens, \
             COALESCE(SUM(output_tokens), 0)::BIGINT AS total_output_tokens, \
             COUNT(*)::BIGINT AS request_count \
             FROM spend_events \
             WHERE created_at >= $1 \
             GROUP BY caller, provider, billing_mode \
             ORDER BY total_cost_usd DESC",
        )
        .bind(since)
        .fetch_all(&self.pool)
        .await
        .map_err(|err| map_sqlx_err("summarize_spend", err))?;

        rows.iter()
            .map(|row| {
                Ok(SpendSummaryRow {
                    caller: row
                        .try_get("caller")
                        .map_err(|err| GatewayError::Storage(format!("decode caller: {err}")))?,
                    provider: row
                        .try_get("provider")
                        .map_err(|err| GatewayError::Storage(format!("decode provider: {err}")))?,
                    billing_mode: row.try_get("billing_mode").map_err(|err| {
                        GatewayError::Storage(format!("decode billing_mode: {err}"))
                    })?,
                    total_cost_usd: row.try_get("total_cost_usd").map_err(|err| {
                        GatewayError::Storage(format!("decode total_cost_usd: {err}"))
                    })?,
                    total_input_tokens: row.try_get("total_input_tokens").map_err(|err| {
                        GatewayError::Storage(format!("decode total_input_tokens: {err}"))
                    })?,
                    total_output_tokens: row.try_get("total_output_tokens").map_err(|err| {
                        GatewayError::Storage(format!("decode total_output_tokens: {err}"))
                    })?,
                    request_count: row.try_get("request_count").map_err(|err| {
                        GatewayError::Storage(format!("decode request_count: {err}"))
                    })?,
                })
            })
            .collect()
    }

    async fn list_aliases(&self) -> Result<Vec<ModelAlias>, GatewayError> {
        let rows = sqlx::query(
            "SELECT alias, target_provider, target_model, fallback_provider, fallback_model, \
             enabled, updated_at FROM model_aliases ORDER BY alias ASC",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(|err| map_sqlx_err("list_aliases", err))?;

        rows.iter().map(row_to_alias).collect()
    }

    async fn upsert_alias(&self, alias: ModelAlias) -> Result<ModelAlias, GatewayError> {
        let row = sqlx::query(
            "INSERT INTO model_aliases \
             (alias, target_provider, target_model, fallback_provider, fallback_model, enabled, updated_at) \
             VALUES ($1, $2, $3, $4, $5, $6, $7) \
             ON CONFLICT (alias) DO UPDATE \
             SET target_provider = EXCLUDED.target_provider, \
                 target_model = EXCLUDED.target_model, \
                 fallback_provider = EXCLUDED.fallback_provider, \
                 fallback_model = EXCLUDED.fallback_model, \
                 enabled = EXCLUDED.enabled, \
                 updated_at = EXCLUDED.updated_at \
             RETURNING alias, target_provider, target_model, fallback_provider, fallback_model, \
             enabled, updated_at",
        )
        .bind(alias.alias)
        .bind(alias.target_provider.as_str())
        .bind(alias.target_model)
        .bind(alias.fallback_provider.map(|p| p.as_str().to_owned()))
        .bind(alias.fallback_model)
        .bind(alias.enabled)
        .bind(alias.updated_at)
        .fetch_one(&self.pool)
        .await
        .map_err(|err| map_sqlx_err("upsert_alias", err))?;

        row_to_alias(&row)
    }

    async fn delete_alias(&self, alias: &str) -> Result<(), GatewayError> {
        let result = sqlx::query("DELETE FROM model_aliases WHERE alias = $1")
            .bind(alias)
            .execute(&self.pool)
            .await
            .map_err(|err| map_sqlx_err("delete_alias", err))?;

        if result.rows_affected() == 0 {
            return Err(GatewayError::NotFound(format!("alias '{alias}' not found")));
        }
        Ok(())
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
        let id = Uuid::new_v4();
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
        .bind(id)
        .bind(scope.as_str())
        .bind(target)
        .bind(reason)
        .bind(active)
        .bind(now)
        .fetch_one(&self.pool)
        .await
        .map_err(|err| map_sqlx_err("upsert_kill_switch", err))?;

        row_to_kill_switch(&row)
    }

    async fn upsert_quota_snapshot(&self, snapshot: QuotaSnapshot) -> Result<(), GatewayError> {
        let mut tx = self
            .pool
            .begin()
            .await
            .map_err(|err| map_sqlx_err("upsert_quota_snapshot begin", err))?;

        for window in &snapshot.windows {
            sqlx::query(
                "INSERT INTO subscription_quotas \
                 (provider, account_key, window_id, window_label, window_kind, used_percent, \
                  resets_at, plan_tier, credits_balance, source_cli, host, updated_at) \
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) \
                 ON CONFLICT (provider, account_key, window_id) DO UPDATE \
                 SET window_label = EXCLUDED.window_label, \
                     window_kind = EXCLUDED.window_kind, \
                     used_percent = EXCLUDED.used_percent, \
                     resets_at = EXCLUDED.resets_at, \
                     plan_tier = EXCLUDED.plan_tier, \
                     credits_balance = EXCLUDED.credits_balance, \
                     source_cli = EXCLUDED.source_cli, \
                     host = EXCLUDED.host, \
                     updated_at = EXCLUDED.updated_at",
            )
            .bind(snapshot.provider.as_str())
            .bind(&snapshot.account_key)
            .bind(&window.window_id)
            .bind(&window.window_label)
            .bind(&window.window_kind)
            .bind(window.used_percent)
            .bind(window.resets_at)
            .bind(&snapshot.plan_tier)
            .bind(&snapshot.credits_balance)
            .bind(&snapshot.source_cli)
            .bind(&snapshot.host)
            .bind(snapshot.captured_at)
            .execute(&mut *tx)
            .await
            .map_err(|err| map_sqlx_err("upsert_quota_snapshot", err))?;
        }

        tx.commit()
            .await
            .map_err(|err| map_sqlx_err("upsert_quota_snapshot commit", err))?;
        Ok(())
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

        let mut grouped: BTreeMap<(String, String), QuotaSnapshot> = BTreeMap::new();
        let mut plan_at: BTreeMap<(String, String), DateTime<Utc>> = BTreeMap::new();
        for row in rows {
            let provider_raw: String = row
                .try_get("provider")
                .map_err(|err| GatewayError::Storage(format!("decode provider: {err}")))?;
            let account_key: String = row
                .try_get("account_key")
                .map_err(|err| GatewayError::Storage(format!("decode account_key: {err}")))?;
            let updated_at: DateTime<Utc> = row
                .try_get("updated_at")
                .map_err(|err| GatewayError::Storage(format!("decode updated_at: {err}")))?;

            let window = QuotaWindow {
                window_id: row
                    .try_get("window_id")
                    .map_err(|err| GatewayError::Storage(format!("decode window_id: {err}")))?,
                window_label: row
                    .try_get("window_label")
                    .map_err(|err| GatewayError::Storage(format!("decode window_label: {err}")))?,
                window_kind: row
                    .try_get("window_kind")
                    .map_err(|err| GatewayError::Storage(format!("decode window_kind: {err}")))?,
                used_percent: row
                    .try_get("used_percent")
                    .map_err(|err| GatewayError::Storage(format!("decode used_percent: {err}")))?,
                resets_at: row
                    .try_get("resets_at")
                    .map_err(|err| GatewayError::Storage(format!("decode resets_at: {err}")))?,
            };

            let source_cli: String = row
                .try_get("source_cli")
                .map_err(|err| GatewayError::Storage(format!("decode source_cli: {err}")))?;
            let host: String = row
                .try_get("host")
                .map_err(|err| GatewayError::Storage(format!("decode host: {err}")))?;
            let plan_tier: Option<String> = row
                .try_get("plan_tier")
                .map_err(|err| GatewayError::Storage(format!("decode plan_tier: {err}")))?;
            let credits_balance: Option<String> = row
                .try_get("credits_balance")
                .map_err(|err| GatewayError::Storage(format!("decode credits_balance: {err}")))?;

            let key = (provider_raw.clone(), account_key.clone());
            match grouped.get_mut(&key) {
                Some(existing) => {
                    if updated_at > existing.captured_at {
                        existing.captured_at = updated_at;
                    }
                    let current_plan_at =
                        plan_at.get(&key).copied().unwrap_or(existing.captured_at);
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
                    let snapshot = QuotaSnapshot {
                        provider: Provider::parse(&provider_raw)?,
                        account_key,
                        source_cli,
                        host,
                        plan_tier,
                        credits_balance,
                        windows: vec![window],
                        captured_at: updated_at,
                    };
                    grouped.insert(key, snapshot);
                }
            }
        }

        Ok(grouped.into_values().collect())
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
                let provider_raw: String = row
                    .try_get("provider")
                    .map_err(|err| GatewayError::Storage(format!("decode provider: {err}")))?;
                Ok(ProviderPriority {
                    provider: Provider::parse(&provider_raw)?,
                    priority: row
                        .try_get("priority")
                        .map_err(|err| GatewayError::Storage(format!("decode priority: {err}")))?,
                    updated_at: row.try_get("updated_at").map_err(|err| {
                        GatewayError::Storage(format!("decode updated_at: {err}"))
                    })?,
                })
            })
            .collect()
    }

    async fn set_priority(&self, provider: Provider, priority: i32) -> Result<(), GatewayError> {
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
        .execute(&self.pool)
        .await
        .map_err(|err| map_sqlx_err("set_priority", err))?;
        Ok(())
    }

    async fn record_trace_archive(&self, row: TraceArchiveRow) -> Result<(), GatewayError> {
        sqlx::query(
            "INSERT INTO trace_archive_index \
             (trace_id, span_id, parent_span_id, billing_mode, provider, model, caller, host, \
              session_id, subject_kind, subject_id, archive_bucket, archive_key, sha256, \
              compressed_bytes, uncompressed_bytes, input_tokens, output_tokens, cost_usd, \
              status_code, started_at) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, \
                     $17, $18, $19, $20, $21) \
             ON CONFLICT (trace_id, span_id) DO UPDATE \
             SET archive_bucket = EXCLUDED.archive_bucket, \
                 archive_key = EXCLUDED.archive_key, \
                 sha256 = EXCLUDED.sha256, \
                 compressed_bytes = EXCLUDED.compressed_bytes, \
                 uncompressed_bytes = EXCLUDED.uncompressed_bytes, \
                 input_tokens = EXCLUDED.input_tokens, \
                 output_tokens = EXCLUDED.output_tokens, \
                 cost_usd = EXCLUDED.cost_usd, \
                 status_code = EXCLUDED.status_code",
        )
        .bind(row.trace_id)
        .bind(row.span_id)
        .bind(row.parent_span_id)
        .bind(row.billing_mode.as_str())
        .bind(row.provider.as_str())
        .bind(row.model)
        .bind(row.caller)
        .bind(row.host)
        .bind(row.session_id)
        .bind(row.subject_kind)
        .bind(row.subject_id)
        .bind(row.archive_bucket)
        .bind(row.archive_key)
        .bind(row.sha256)
        .bind(row.compressed_bytes)
        .bind(row.uncompressed_bytes)
        .bind(row.input_tokens)
        .bind(row.output_tokens)
        .bind(row.cost_usd)
        .bind(row.status_code)
        .bind(row.started_at)
        .execute(&self.pool)
        .await
        .map_err(|err| map_sqlx_err("record_trace_archive", err))?;

        Ok(())
    }

    async fn query_traces(&self, query: TraceQuery) -> Result<Vec<TraceArchiveRow>, GatewayError> {
        let mut builder: QueryBuilder<'_, Postgres> = QueryBuilder::new(
            "SELECT trace_id, span_id, parent_span_id, billing_mode, provider, model, caller, \
             host, session_id, subject_kind, subject_id, archive_bucket, archive_key, sha256, \
             compressed_bytes, uncompressed_bytes, input_tokens, output_tokens, cost_usd, \
             status_code, started_at FROM trace_archive_index WHERE 1=1",
        );

        if let Some(provider) = query.provider {
            builder.push(" AND provider = ");
            builder.push_bind(provider.as_str().to_owned());
        }
        if let Some(mode) = query.billing_mode {
            builder.push(" AND billing_mode = ");
            builder.push_bind(mode.as_str().to_owned());
        }
        if let Some(caller) = query.caller {
            builder.push(" AND caller = ");
            builder.push_bind(caller);
        }
        if let Some(session_id) = query.session_id {
            builder.push(" AND session_id = ");
            builder.push_bind(session_id);
        }

        let limit = query.limit.unwrap_or(100).clamp(1, 1000);
        builder.push(" ORDER BY started_at DESC LIMIT ");
        builder.push_bind(limit);

        let rows = builder
            .build()
            .fetch_all(&self.pool)
            .await
            .map_err(|err| map_sqlx_err("query_traces", err))?;

        rows.iter().map(row_to_trace).collect()
    }
}

#[derive(Debug, Default)]
struct MemoryState {
    virtual_keys: HashMap<Uuid, VirtualKeyRecord>,
    budgets: HashMap<(Uuid, String), BudgetPolicy>,
    spend_events: Vec<SpendEventRecord>,
    aliases: HashMap<String, ModelAlias>,
    kill_switches: HashMap<(String, String), KillSwitch>,
    quotas: HashMap<(String, String), QuotaSnapshot>,
    priorities: HashMap<String, ProviderPriority>,
    traces: HashMap<(String, String), TraceArchiveRow>,
}

/// Thread-safe in-memory [`GatewayStore`] for unit/integration tests and local `--smoke` mode.
#[derive(Debug, Default)]
pub struct MemoryStore {
    state: RwLock<MemoryState>,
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
            .find(|k| k.key_hash == key_hash)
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

        let record = VirtualKeyRecord {
            id: Uuid::new_v4(),
            name: input.name,
            key_prefix,
            key_hash,
            workload: input.workload,
            owner: input.owner,
            allowed_providers: input.allowed_providers,
            allowed_models: input.allowed_models,
            rpm_limit: input.rpm_limit,
            tpm_limit: input.tpm_limit,
            enabled: true,
            created_at: Utc::now(),
            revoked_at: None,
        };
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
            .map(|e| e.cost_usd)
            .sum();
        Ok(total)
    }

    async fn record_spend(&self, event: SpendEventRecord) -> Result<(), GatewayError> {
        let mut guard = self.state.write().await;
        guard.spend_events.push(event);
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
            });
            entry.total_cost_usd += ev.cost_usd;
            entry.total_input_tokens = entry
                .total_input_tokens
                .saturating_add(u64_to_i64(ev.usage.input_tokens));
            entry.total_output_tokens = entry
                .total_output_tokens
                .saturating_add(u64_to_i64(ev.usage.output_tokens));
            entry.request_count = entry.request_count.saturating_add(1);
        }

        let mut rows: Vec<SpendSummaryRow> = grouped.into_values().collect();
        rows.sort_by(|a, b| b.total_cost_usd.total_cmp(&a.total_cost_usd));
        Ok(rows)
    }

    async fn list_aliases(&self) -> Result<Vec<ModelAlias>, GatewayError> {
        let guard = self.state.read().await;
        let mut items: Vec<ModelAlias> = guard.aliases.values().cloned().collect();
        items.sort_by(|a, b| a.alias.cmp(&b.alias));
        Ok(items)
    }

    async fn upsert_alias(&self, alias: ModelAlias) -> Result<ModelAlias, GatewayError> {
        let mut guard = self.state.write().await;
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
                    existing.plan_tier = snapshot.plan_tier;
                    existing.credits_balance = snapshot.credits_balance;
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
                provider,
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
        let mut items: Vec<TraceArchiveRow> = guard
            .traces
            .values()
            .filter(|t| query.provider.is_none_or(|p| t.provider == p))
            .filter(|t| query.billing_mode.is_none_or(|m| t.billing_mode == m))
            .filter(|t| query.caller.as_ref().is_none_or(|c| &t.caller == c))
            .filter(|t| {
                query
                    .session_id
                    .as_ref()
                    .is_none_or(|s| t.session_id.as_ref() == Some(s))
            })
            .cloned()
            .collect();
        items.sort_by_key(|b| std::cmp::Reverse(b.started_at));
        let limit = usize::try_from(query.limit.unwrap_or(100).clamp(1, 1000)).unwrap_or(100);
        items.truncate(limit);
        Ok(items)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::NormalizedUsage;

    #[tokio::test]
    async fn memory_store_virtual_keys_budgets_spend_and_aliases() -> Result<(), GatewayError> {
        let store = MemoryStore::new();
        store.health_check().await?;

        let key = store
            .create_virtual_key(
                CreateVirtualKeyInput {
                    name: "ci-runner".to_owned(),
                    workload: "ci".to_owned(),
                    owner: "jerred".to_owned(),
                    allowed_providers: vec!["openai".to_owned()],
                    allowed_models: vec!["gpt-5".to_owned()],
                    rpm_limit: Some(60),
                    tpm_limit: Some(100_000),
                },
                "gw_deadbeef".to_owned(),
                "hash123".to_owned(),
            )
            .await?;

        let found = store.find_virtual_key_by_hash("hash123").await?;
        assert!(found.is_some());
        assert_eq!(found.as_ref().map(|k| k.name.as_str()), Some("ci-runner"));

        store.set_virtual_key_enabled(key.id, false).await?;
        let disabled = store.find_virtual_key_by_hash("hash123").await?;
        assert_eq!(disabled.as_ref().map(|k| k.enabled), Some(false));
        assert!(disabled.and_then(|k| k.revoked_at).is_some());

        let budget = store
            .upsert_budget(key.id, BudgetPeriod::Daily, Some(5.0), 10.0)
            .await?;
        assert!((budget.hard_limit_usd - 10.0).abs() < f64::EPSILON);

        let now = Utc::now();
        store
            .record_spend(SpendEventRecord {
                id: Uuid::new_v4(),
                virtual_key_id: Some(key.id),
                caller: "ci-runner".to_owned(),
                host: "karpathy".to_owned(),
                billing_mode: BillingMode::Api,
                provider: Provider::Openai,
                model: "gpt-5".to_owned(),
                usage: NormalizedUsage {
                    input_tokens: 100,
                    output_tokens: 50,
                    ..Default::default()
                },
                cost_usd: 3.25,
                status_code: 200,
                duration_ms: 120,
                created_at: now,
            })
            .await?;

        let spent = store
            .spend_since(key.id, now - chrono::Duration::hours(1))
            .await?;
        assert!((spent - 3.25).abs() < 1e-9);

        let summary = store
            .summarize_spend(now - chrono::Duration::hours(1))
            .await?;
        assert_eq!(summary.len(), 1);
        assert_eq!(summary[0].request_count, 1);

        let alias = store
            .upsert_alias(ModelAlias {
                alias: "fast".to_owned(),
                target_provider: Provider::Groq,
                target_model: "llama-3.3-70b".to_owned(),
                fallback_provider: None,
                fallback_model: None,
                enabled: true,
                updated_at: now,
            })
            .await?;
        assert_eq!(alias.target_provider, Provider::Groq);
        assert_eq!(store.list_aliases().await?.len(), 1);
        store.delete_alias("fast").await?;
        assert!(store.list_aliases().await?.is_empty());

        Ok(())
    }

    #[tokio::test]
    async fn memory_store_quotas_priorities_and_traces() -> Result<(), GatewayError> {
        let store = MemoryStore::new();
        let now = Utc::now();

        store
            .upsert_quota_snapshot(QuotaSnapshot {
                provider: Provider::Anthropic,
                account_key: "default".to_owned(),
                source_cli: "claude".to_owned(),
                host: "macbook".to_owned(),
                plan_tier: Some("max".to_owned()),
                credits_balance: None,
                windows: vec![QuotaWindow {
                    window_id: "5h".to_owned(),
                    window_label: "5-hour".to_owned(),
                    window_kind: "rolling".to_owned(),
                    used_percent: 42.5,
                    resets_at: Some(now + chrono::Duration::hours(2)),
                }],
                captured_at: now,
            })
            .await?;
        assert_eq!(store.list_quotas().await?.len(), 1);

        store.set_priority(Provider::Anthropic, 1).await?;
        store.set_priority(Provider::Openai, 2).await?;
        let priorities = store.list_priorities().await?;
        assert_eq!(priorities.len(), 2);
        assert_eq!(priorities[0].provider, Provider::Anthropic);

        store
            .record_trace_archive(TraceArchiveRow {
                trace_id: "0123456789abcdef0123456789abcdef".to_owned(),
                span_id: "0123456789abcdef".to_owned(),
                parent_span_id: None,
                billing_mode: BillingMode::Api,
                provider: Provider::Openai,
                model: "gpt-5".to_owned(),
                caller: "tester".to_owned(),
                host: "local".to_owned(),
                session_id: Some("sess-1".to_owned()),
                subject_kind: None,
                subject_id: None,
                archive_bucket: "llm-archive".to_owned(),
                archive_key: "traces/1.json.gz".to_owned(),
                sha256: "abc".to_owned(),
                compressed_bytes: 120,
                uncompressed_bytes: 400,
                input_tokens: 10,
                output_tokens: 20,
                cost_usd: 0.01,
                status_code: 200,
                started_at: now,
            })
            .await?;

        let traces = store
            .query_traces(TraceQuery {
                session_id: Some("sess-1".to_owned()),
                ..Default::default()
            })
            .await?;
        assert_eq!(traces.len(), 1);
        Ok(())
    }

    #[tokio::test]
    async fn usage_plan_survives_an_older_settings_snapshot() -> Result<(), GatewayError> {
        let store = MemoryStore::new();
        let usage_at = Utc::now();
        let settings_at = usage_at - chrono::Duration::hours(1);
        store
            .upsert_quota_snapshot(QuotaSnapshot {
                provider: Provider::Xai,
                account_key: "default".to_owned(),
                source_cli: crate::types::GROK_USAGE_SOURCE_CLI.to_owned(),
                host: "macbook".to_owned(),
                plan_tier: Some("Premium".to_owned()),
                credits_balance: None,
                windows: vec![QuotaWindow {
                    window_id: "weekly".to_owned(),
                    window_label: "Weekly".to_owned(),
                    window_kind: "weekly".to_owned(),
                    used_percent: 20.5,
                    resets_at: Some(usage_at),
                }],
                captured_at: usage_at,
            })
            .await?;
        store
            .upsert_quota_snapshot(QuotaSnapshot {
                provider: Provider::Xai,
                account_key: "default".to_owned(),
                source_cli: "grok-cli".to_owned(),
                host: "macbook".to_owned(),
                plan_tier: Some("SuperGrok".to_owned()),
                credits_balance: None,
                windows: vec![QuotaWindow {
                    window_id: "requests".to_owned(),
                    window_label: "requests limit".to_owned(),
                    window_kind: "requests".to_owned(),
                    used_percent: 10.0,
                    resets_at: None,
                }],
                captured_at: settings_at,
            })
            .await?;

        let quotas = store.list_quotas().await?;
        assert_eq!(quotas.len(), 1);
        assert_eq!(quotas[0].plan_tier.as_deref(), Some("Premium"));
        assert_eq!(quotas[0].source_cli, crate::types::GROK_USAGE_SOURCE_CLI);
        assert_eq!(quotas[0].windows.len(), 2);

        store
            .upsert_quota_snapshot(QuotaSnapshot {
                provider: Provider::Xai,
                account_key: "default".to_owned(),
                source_cli: "grok-cli".to_owned(),
                host: "macbook".to_owned(),
                plan_tier: Some("SuperGrok".to_owned()),
                credits_balance: None,
                windows: vec![QuotaWindow {
                    window_id: "requests".to_owned(),
                    window_label: "requests limit".to_owned(),
                    window_kind: "requests".to_owned(),
                    used_percent: 11.0,
                    resets_at: None,
                }],
                captured_at: usage_at + chrono::Duration::minutes(5),
            })
            .await?;
        let replaced = store.list_quotas().await?;
        assert_eq!(replaced[0].plan_tier.as_deref(), Some("SuperGrok"));
        Ok(())
    }
}
