//! [`LimitStore`] for the PostgreSQL and in-memory stores.

use super::{MemoryState, MemoryStore, PostgresStore, map_sqlx_err};
use crate::anthropic_batch::ledger::{provider_budget_debit_since, shared_debit_since};
use crate::types::limits::{
    LimitStore, RATE_LIMIT_WINDOW_SECONDS, RateAdmission, RateOutcome, RateUsage, SharedBudget,
    SharedBudgetEnforcement,
};
use crate::types::{
    BillingMode, BudgetPeriod, GatewayError, Provider, SpendEventRecord, VirtualKeyRecord,
};
use async_trait::async_trait;
use chrono::{DateTime, DurationRound, TimeDelta, Utc};
use uuid::Uuid;

type SharedBudgetRow = (
    Uuid,
    Option<String>,
    String,
    Option<f64>,
    f64,
    DateTime<Utc>,
    DateTime<Utc>,
    bool,
    Option<i16>,
    Option<String>,
);

fn shared_budget(row: SharedBudgetRow) -> Result<SharedBudget, GatewayError> {
    let (
        id,
        provider,
        period,
        soft_limit_usd,
        hard_limit_usd,
        created_at,
        updated_at,
        warning_only,
        billing_cycle_day,
        billing_account_id,
    ) = row;
    Ok(SharedBudget {
        id,
        provider: provider.as_deref().map(Provider::parse).transpose()?,
        period: BudgetPeriod::parse(&period)?,
        soft_limit_usd,
        hard_limit_usd,
        enforcement: SharedBudgetEnforcement {
            warning_only,
            billing_cycle_day,
            billing_account_id,
        },
        created_at,
        updated_at,
    })
}

#[async_trait]
impl LimitStore for PostgresStore {
    async fn list_shared_budgets(&self) -> Result<Vec<SharedBudget>, GatewayError> {
        sqlx::query_as::<_, SharedBudgetRow>(
            "SELECT id, provider, period, soft_limit_usd, hard_limit_usd, created_at, updated_at, warning_only, billing_cycle_day, billing_account_id \
             FROM shared_budgets ORDER BY provider NULLS FIRST, period",
        )
        .fetch_all(self.pool())
        .await
        .map_err(|err| map_sqlx_err("list_shared_budgets", err))?
        .into_iter()
        .map(shared_budget)
        .collect()
    }

    async fn upsert_shared_budget_with_enforcement(
        &self,
        provider: Option<Provider>,
        period: BudgetPeriod,
        soft_limit_usd: Option<f64>,
        hard_limit_usd: f64,
        enforcement: SharedBudgetEnforcement,
    ) -> Result<SharedBudget, GatewayError> {
        let mut tx = self.policy_change().await?;
        let row = sqlx::query_as::<_, SharedBudgetRow>(
            "INSERT INTO shared_budgets (id, provider, period, soft_limit_usd, hard_limit_usd, warning_only, billing_cycle_day, billing_account_id) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8) \
             ON CONFLICT (provider, period) DO UPDATE \
             SET soft_limit_usd = EXCLUDED.soft_limit_usd, \
                 hard_limit_usd = EXCLUDED.hard_limit_usd, \
                 warning_only = EXCLUDED.warning_only, billing_cycle_day = EXCLUDED.billing_cycle_day, \
                 billing_account_id = EXCLUDED.billing_account_id, \
                 updated_at = NOW() \
             RETURNING id, provider, period, soft_limit_usd, hard_limit_usd, created_at, updated_at, warning_only, billing_cycle_day, billing_account_id",
        )
        .bind(Uuid::new_v4())
        .bind(provider.map(Provider::as_str))
        .bind(period.as_str())
        .bind(soft_limit_usd)
        .bind(hard_limit_usd)
        .bind(enforcement.warning_only)
        .bind(enforcement.billing_cycle_day)
        .bind(enforcement.billing_account_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|err| map_sqlx_err("upsert_shared_budget", err))?;
        tx.commit()
            .await
            .map_err(|err| map_sqlx_err("upsert_shared_budget", err))?;
        shared_budget(row)
    }

    async fn provider_budget_debit_since(
        &self,
        provider: Provider,
        account: &str,
        since: DateTime<Utc>,
    ) -> Result<f64, GatewayError> {
        provider_budget_debit_since(self.pool(), provider, account, since).await
    }

    async fn shared_debit_since(
        &self,
        provider: Option<Provider>,
        since: DateTime<Utc>,
    ) -> Result<f64, GatewayError> {
        shared_debit_since(self.pool(), provider, since).await
    }

    async fn admit_request(
        &self,
        key: &VirtualKeyRecord,
        estimated_tokens: u64,
    ) -> Result<RateOutcome, GatewayError> {
        let db_error = |err| map_sqlx_err("admit_request", err);
        let mut tx = self.pool().begin().await.map_err(db_error)?;
        // Replicas take turns per key. The first request of a second also takes a KEY SHARE lock
        // on the key's row, through the foreign key. Whoever holds a FOR UPDATE lock on that row
        // stops the key's requests, so the ledger takes FOR NO KEY UPDATE.
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended('rate_limit:' || $1::text, 0))")
            .bind(key.id)
            .execute(&mut *tx)
            .await
            .map_err(db_error)?;
        // The oldest bucket counts until its whole second is outside the window, so a limit is
        // never exceeded. The database clock is the one all replicas share.
        let (bucket, requests, tokens) = sqlx::query_as::<_, (DateTime<Utc>, i64, i64)>(
            "WITH clock AS (SELECT date_trunc('second', clock_timestamp()) AS bucket) \
             SELECT clock.bucket, COALESCE(SUM(request_count), 0)::BIGINT, \
                    COALESCE(SUM(token_count), 0)::BIGINT \
             FROM clock LEFT JOIN rate_limit_buckets \
               ON virtual_key_id = $1 \
              AND bucket_start >= clock.bucket - make_interval(secs => $2) \
             GROUP BY clock.bucket",
        )
        .bind(key.id)
        .bind(RATE_LIMIT_WINDOW_SECONDS as f64)
        .fetch_one(&mut *tx)
        .await
        .map_err(db_error)?;
        if let Some(reason) = (RateUsage { requests, tokens }).refusal(key, estimated_tokens) {
            return Ok(RateOutcome::Limited(reason));
        }
        sqlx::query(
            "DELETE FROM rate_limit_buckets \
             WHERE virtual_key_id = $1 AND bucket_start < $2 - INTERVAL '5 minutes'",
        )
        .bind(key.id)
        .bind(bucket)
        .execute(&mut *tx)
        .await
        .map_err(db_error)?;
        sqlx::query(
            "INSERT INTO rate_limit_buckets (virtual_key_id, bucket_start, request_count, token_count) \
             VALUES ($1, $2, 1, $3) \
             ON CONFLICT (virtual_key_id, bucket_start) DO UPDATE \
             SET request_count = rate_limit_buckets.request_count + 1, \
                 token_count = rate_limit_buckets.token_count + EXCLUDED.token_count",
        )
        .bind(key.id)
        .bind(bucket)
        .bind(i64::try_from(estimated_tokens).unwrap_or(i64::MAX))
        .execute(&mut *tx)
        .await
        .map_err(db_error)?;
        tx.commit().await.map_err(db_error)?;
        Ok(RateOutcome::Admitted(RateAdmission {
            key_id: key.id,
            bucket,
            estimated_tokens,
        }))
    }

    async fn adjust_rate_tokens(
        &self,
        key_id: Uuid,
        bucket: Option<DateTime<Utc>>,
        delta: i64,
    ) -> Result<(), GatewayError> {
        let query = match bucket {
            // A bucket that is already gone no longer counts against anything.
            Some(bucket) => sqlx::query(
                "UPDATE rate_limit_buckets SET token_count = GREATEST(token_count + $2, 0) \
                 WHERE virtual_key_id = $1 AND bucket_start = $3",
            )
            .bind(key_id)
            .bind(delta)
            .bind(bucket),
            None => sqlx::query(
                "INSERT INTO rate_limit_buckets (virtual_key_id, bucket_start, token_count) \
                 VALUES ($1, date_trunc('second', clock_timestamp()), GREATEST($2, 0)) \
                 ON CONFLICT (virtual_key_id, bucket_start) DO UPDATE \
                 SET token_count = GREATEST(rate_limit_buckets.token_count + $2, 0)",
            )
            .bind(key_id)
            .bind(delta),
        };
        query
            .execute(self.pool())
            .await
            .map_err(|err| map_sqlx_err("adjust_rate_tokens", err))?;
        Ok(())
    }
}

fn current_bucket() -> Result<DateTime<Utc>, GatewayError> {
    Utc::now()
        .duration_trunc(TimeDelta::seconds(1))
        .map_err(|err| GatewayError::Internal(format!("rate-limit clock: {err}")))
}

impl MemoryState {
    pub(super) fn rate_usage(&self, key_id: Uuid, bucket: DateTime<Utc>) -> RateUsage {
        let oldest = bucket - TimeDelta::seconds(RATE_LIMIT_WINDOW_SECONDS);
        self.rate_buckets
            .iter()
            .filter(|((key, start), _)| *key == key_id && *start >= oldest)
            .fold(RateUsage::default(), |sum, (_, used)| RateUsage {
                requests: sum.requests.saturating_add(used.requests),
                tokens: sum.tokens.saturating_add(used.tokens),
            })
    }
}

#[async_trait]
impl LimitStore for MemoryStore {
    async fn list_shared_budgets(&self) -> Result<Vec<SharedBudget>, GatewayError> {
        let mut budgets = self.state.read().await.shared_budgets.clone();
        // As PostgreSQL orders them: the first one exceeded names the reason for a refusal.
        budgets.sort_by_key(|b| (b.provider.map(Provider::as_str), b.period.as_str()));
        Ok(budgets)
    }

    async fn upsert_shared_budget_with_enforcement(
        &self,
        provider: Option<Provider>,
        period: BudgetPeriod,
        soft_limit_usd: Option<f64>,
        hard_limit_usd: f64,
        enforcement: SharedBudgetEnforcement,
    ) -> Result<SharedBudget, GatewayError> {
        let mut state = self.state.write().await;
        let now = Utc::now();
        let existing = state
            .shared_budgets
            .iter()
            .position(|budget| budget.provider == provider && budget.period == period)
            .map(|at| state.shared_budgets.remove(at));
        let saved = SharedBudget {
            id: existing.as_ref().map_or_else(Uuid::new_v4, |b| b.id),
            provider,
            period,
            soft_limit_usd,
            hard_limit_usd,
            enforcement,
            created_at: existing.map_or(now, |b| b.created_at),
            updated_at: now,
        };
        state.shared_budgets.push(saved.clone());
        Ok(saved)
    }

    async fn provider_budget_debit_since(
        &self,
        provider: Provider,
        _account: &str,
        since: DateTime<Utc>,
    ) -> Result<f64, GatewayError> {
        Ok(self
            .state
            .read()
            .await
            .spend_events
            .iter()
            .filter(|event| {
                event.provider == provider.into()
                    && event.billing_mode == BillingMode::Api
                    && event.created_at >= since
                    && event.cost_basis == Some(crate::types::CostBasis::ProviderReported)
            })
            .map(|event| event.cost_usd)
            .sum())
    }

    async fn shared_debit_since(
        &self,
        provider: Option<Provider>,
        since: DateTime<Utc>,
    ) -> Result<f64, GatewayError> {
        let state = self.state.read().await;
        Ok(state
            .spend_events
            .iter()
            .filter(|e| e.billing_mode == BillingMode::Api && e.created_at >= since)
            .filter(|e| provider.is_none_or(|p| e.provider == p.into()))
            .map(SpendEventRecord::budget_usd)
            .sum())
    }

    async fn admit_request(
        &self,
        key: &VirtualKeyRecord,
        estimated_tokens: u64,
    ) -> Result<RateOutcome, GatewayError> {
        let mut state = self.state.write().await;
        let bucket = current_bucket()?;
        if let Some(reason) = state
            .rate_usage(key.id, bucket)
            .refusal(key, estimated_tokens)
        {
            return Ok(RateOutcome::Limited(reason));
        }
        let oldest = bucket - TimeDelta::minutes(5);
        state.rate_buckets.retain(|(_, start), _| *start >= oldest);
        let used = state.rate_buckets.entry((key.id, bucket)).or_default();
        used.requests += 1;
        used.tokens = used
            .tokens
            .saturating_add(i64::try_from(estimated_tokens).unwrap_or(i64::MAX));
        Ok(RateOutcome::Admitted(RateAdmission {
            key_id: key.id,
            bucket,
            estimated_tokens,
        }))
    }

    async fn adjust_rate_tokens(
        &self,
        key_id: Uuid,
        bucket: Option<DateTime<Utc>>,
        delta: i64,
    ) -> Result<(), GatewayError> {
        let mut state = self.state.write().await;
        let used = match bucket {
            Some(bucket) => state.rate_buckets.get_mut(&(key_id, bucket)),
            None => Some(
                state
                    .rate_buckets
                    .entry((key_id, current_bucket()?))
                    .or_default(),
            ),
        };
        if let Some(used) = used {
            used.tokens = used.tokens.saturating_add(delta).max(0);
        }
        Ok(())
    }
}
