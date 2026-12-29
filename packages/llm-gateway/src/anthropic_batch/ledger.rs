use crate::anthropic_batch::results::{BatchItemOutcome, BatchItemResult};
use crate::catalog::ModelCatalog;
use crate::db::map_sqlx_err;
use crate::db_ledger::insert_spend_event;
use crate::types::limits::BudgetScope;
use crate::types::{
    BillingMode, BudgetPeriod, CallerContext, CostBasis, GatewayError, NormalizedUsage,
    PolicyRejection, Provider, RejectionReason, SpendEventDetails, SpendEventRecord,
};
use chrono::{DateTime, Utc};
use sqlx::{Executor, PgPool, Postgres};
use std::collections::HashMap;
use uuid::Uuid;

mod reconciliation;
mod recovery;
pub(crate) use reconciliation::{ReconciliationLease, ReconciliationStatus};
pub(crate) use recovery::UnresolvedBatch;

pub(crate) struct BatchReservationItem {
    pub(crate) custom_id: String,
    pub(crate) cost_usd: f64,
}

pub(crate) struct BatchReservation<'a> {
    pub(crate) caller: &'a CallerContext,
    pub(crate) version: &'a str,
    pub(crate) beta: Option<&'a str>,
    pub(crate) items: &'a [BatchReservationItem],
}

#[derive(Debug, Clone)]
pub(crate) struct BatchLedger {
    pool: PgPool,
}

#[derive(Debug, Clone)]
pub(crate) struct OwnedBatch {
    pub(crate) id: Uuid,
    pub(crate) owner: Uuid,
    pub(crate) caller: String,
    pub(crate) host: String,
    pub(crate) version: String,
    pub(crate) beta: Option<String>,
    pub(crate) provider_id: String,
    pub(crate) ended_at: Option<DateTime<Utc>>,
    pub(crate) settled_at: Option<DateTime<Utc>>,
}

type OwnedBatchRow = (
    Uuid,
    Uuid,
    String,
    String,
    String,
    Option<String>,
    String,
    Option<DateTime<Utc>>,
    Option<DateTime<Utc>>,
);

impl From<OwnedBatchRow> for OwnedBatch {
    fn from(
        (id, owner, caller, host, version, beta, provider_id, ended_at, settled_at): OwnedBatchRow,
    ) -> Self {
        Self {
            id,
            owner,
            caller,
            host,
            version,
            beta,
            provider_id,
            ended_at,
            settled_at,
        }
    }
}

impl BatchLedger {
    pub(crate) const fn new(pool: PgPool) -> Self {
        Self { pool }
    }

    pub(crate) async fn reserve(
        &self,
        reservation: BatchReservation<'_>,
    ) -> Result<Uuid, PolicyRejection> {
        let key_id = reservation.caller.virtual_key_id.ok_or_else(|| {
            GatewayError::Internal("Anthropic batch reservation has no owner".to_owned())
        })?;
        let mut tx = self.pool.begin().await.map_err(db_error)?;
        // Serialize new reservations for this exact virtual key across replicas. NO KEY leaves
        // other rows free to refer to the key: rate limits and spend would wait otherwise, each
        // with a connection of the pool.
        let key = sqlx::query_as::<_, (bool, bool)>(
            "SELECT enabled AND revoked_at IS NULL, COALESCE(expires_at <= now(), FALSE)
               FROM virtual_keys WHERE id = $1 FOR NO KEY UPDATE",
        )
        .bind(key_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(db_error)?;
        let unusable = match key {
            Some((true, false)) => None,
            Some((true, true)) => Some(RejectionReason::KeyExpired),
            Some((false, _)) | None => Some(RejectionReason::KeyDisabled),
        };
        if let Some(reason) = unusable {
            return Err(PolicyRejection::new(
                reason,
                GatewayError::Forbidden("virtual key is disabled, revoked or expired".to_owned()),
            ));
        }

        let estimate = reservation
            .items
            .iter()
            .map(|item| item.cost_usd)
            .sum::<f64>();
        // Locking the shared rows serializes reservations made with different keys.
        let limits = sqlx::query_as::<_, (bool, Option<String>, String, f64, Option<i16>, Option<String>)>(
            "WITH shared AS (
               SELECT TRUE, provider, period, hard_limit_usd, billing_cycle_day, billing_account_id
               FROM shared_budgets WHERE NOT warning_only AND (provider IS NULL OR provider = 'anthropic')
               ORDER BY id FOR UPDATE)
             SELECT FALSE, NULL, period, hard_limit_usd, NULL, NULL FROM budgets WHERE virtual_key_id = $1
             UNION ALL SELECT * FROM shared",
        )
        .bind(key_id)
        .fetch_all(&mut *tx)
        .await
        .map_err(db_error)?;
        let now = Utc::now();
        for (is_shared, provider, period, limit, cycle_day, account) in limits {
            let provider = provider.as_deref().map(Provider::parse).transpose()?;
            let period = BudgetPeriod::parse(&period)?;
            let since = crate::policy::budget_period_start(period, now, cycle_day);
            let (scope, committed) = if is_shared {
                let scope = provider.map_or(BudgetScope::Global, |_| BudgetScope::Provider);
                let committed = match (provider, account.as_deref()) {
                    (Some(provider), Some(account)) => {
                        provider_budget_debit_since(&mut *tx, provider, account, since).await?
                    }
                    _ => shared_debit_since(&mut *tx, provider, since).await?,
                };
                (scope, committed)
            } else {
                let committed = budget_debit_since(&mut *tx, key_id, since).await?;
                (BudgetScope::VirtualKey, committed)
            };
            if committed + estimate > limit {
                return Err(PolicyRejection::new(
                    scope.rejection(period),
                    GatewayError::BudgetExceeded(format!(
                        "Anthropic batch estimate ${estimate:.4} exceeds remaining {} budget ${:.4}",
                        scope.as_str(),
                        (limit - committed).max(0.0),
                    )),
                ));
            }
        }

        let id = Uuid::new_v4();
        sqlx::query(
            "INSERT INTO anthropic_batches (id, virtual_key_id, caller, host, anthropic_version, anthropic_beta)
            VALUES ($1, $2, $3, $4, $5, $6)",
        )
        .bind(id)
        .bind(key_id)
        .bind(&reservation.caller.caller)
        .bind(&reservation.caller.host)
        .bind(reservation.version)
        .bind(reservation.beta)
        .execute(&mut *tx)
        .await
        .map_err(db_error)?;
        let custom_ids: Vec<_> = reservation
            .items
            .iter()
            .map(|item| item.custom_id.as_str())
            .collect();
        let costs: Vec<_> = reservation.items.iter().map(|item| item.cost_usd).collect();
        sqlx::query(
            "INSERT INTO anthropic_batch_items (batch_id, custom_id, reserved_cost_usd)
            SELECT $1, custom_id, cost FROM UNNEST($2::text[], $3::double precision[]) AS item(custom_id, cost)",
        )
        .bind(id)
        .bind(custom_ids)
        .bind(costs)
        .execute(&mut *tx)
        .await
        .map_err(db_error)?;
        tx.commit().await.map_err(db_error)?;
        Ok(id)
    }

    pub(crate) async fn accept(&self, id: Uuid, provider_id: &str) -> Result<(), GatewayError> {
        let applied = sqlx::query(
            "UPDATE anthropic_batches SET provider_batch_id = $2 WHERE id = $1 AND provider_batch_id IS NULL",
        )
        .bind(id)
        .bind(provider_id)
        .execute(&self.pool)
        .await
        .map_err(db_error)?;
        require_batch(applied.rows_affected())
    }

    pub(crate) async fn reject(&self, id: Uuid) -> Result<(), GatewayError> {
        let released = sqlx::query(
            "DELETE FROM anthropic_batches WHERE id = $1 AND provider_batch_id IS NULL",
        )
        .bind(id)
        .execute(&self.pool)
        .await
        .map_err(db_error)?;
        require_batch(released.rows_affected())
    }

    pub(crate) async fn find_owned(
        &self,
        owner: Uuid,
        provider_id: &str,
    ) -> Result<OwnedBatch, GatewayError> {
        const FIND: &str =
            "SELECT id, virtual_key_id, caller, host, anthropic_version, anthropic_beta,
            provider_batch_id, ended_at, settled_at FROM anthropic_batches
            WHERE virtual_key_id = $1 AND provider_batch_id = $2";
        sqlx::query_as::<_, OwnedBatchRow>(FIND)
            .bind(owner)
            .bind(provider_id)
            .fetch_optional(&self.pool)
            .await
            .map_err(db_error)?
            .map(OwnedBatch::from)
            .ok_or_else(|| GatewayError::NotFound("Anthropic batch not found".to_owned()))
    }

    pub(crate) async fn result_snapshot(
        &self,
        id: Uuid,
    ) -> Result<HashMap<String, Option<String>>, GatewayError> {
        sqlx::query_as::<_, (String, Option<String>)>(
            "SELECT custom_id, outcome FROM anthropic_batch_items WHERE batch_id = $1",
        )
        .bind(id)
        .fetch_all(&self.pool)
        .await
        .map_err(db_error)
        .map(|rows| rows.into_iter().collect())
    }

    pub(crate) async fn settle_result(
        &self,
        batch: &OwnedBatch,
        result: BatchItemResult,
        catalog: &ModelCatalog,
        ended_at: DateTime<Utc>,
    ) -> Result<(), GatewayError> {
        let mut tx = self.pool.begin().await.map_err(db_error)?;
        let previous = sqlx::query_scalar::<_, Option<String>>(
            "SELECT outcome FROM anthropic_batch_items WHERE batch_id = $1 AND custom_id = $2 FOR UPDATE",
        )
        .bind(batch.id)
        .bind(&result.custom_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(db_error)?
        .ok_or_else(|| GatewayError::Upstream("Anthropic returned an unregistered batch item".to_owned()))?;
        let outcome = result.outcome.as_str();
        if let Some(previous) = previous {
            if previous != outcome {
                return Err(GatewayError::Upstream(
                    "Anthropic batch item changed terminal outcome".to_owned(),
                ));
            }
            tx.rollback().await.map_err(db_error)?;
            return Ok(());
        }

        let event_id = if let BatchItemOutcome::Succeeded(billed) = result.outcome {
            let amount = billed.cost_usd(catalog, ended_at).ok_or_else(|| {
                GatewayError::Upstream(format!(
                    "no batch price for Anthropic model '{}'",
                    billed.model
                ))
            })?;
            let event = SpendEventRecord {
                id: Uuid::new_v4(),
                virtual_key_id: Some(batch.owner),
                caller: batch.caller.clone(),
                host: batch.host.clone(),
                billing_mode: BillingMode::Api,
                provider: Provider::Anthropic.into(),
                model: billed.model,
                usage: NormalizedUsage {
                    service_tier: Some("batch".to_owned()),
                    ..billed.usage
                },
                cost_usd: amount,
                cost_basis: Some(CostBasis::Catalog),
                status_code: 200,
                duration_ms: 0,
                created_at: ended_at,
                launch_id: None,
                hc_terminal: None,
                agent_key: None,
                session_id: None,
                trace_id: None,
                details: SpendEventDetails::default(),
            };
            let event_id = event.id;
            insert_spend_event(&event)
                .execute(&mut *tx)
                .await
                .map_err(db_error)?;
            Some(event_id)
        } else {
            None
        };
        sqlx::query(
            "UPDATE anthropic_batch_items SET outcome = $3, spend_event_id = $4
            WHERE batch_id = $1 AND custom_id = $2",
        )
        .bind(batch.id)
        .bind(result.custom_id)
        .bind(outcome)
        .bind(event_id)
        .execute(&mut *tx)
        .await
        .map_err(db_error)?;
        tx.commit().await.map_err(db_error)?;
        Ok(())
    }

    pub(crate) async fn complete(
        &self,
        id: Uuid,
        ended_at: DateTime<Utc>,
    ) -> Result<(), GatewayError> {
        let completed = sqlx::query(
            "UPDATE anthropic_batches SET ended_at = $2, settled_at = COALESCE(settled_at, NOW())
            WHERE id = $1 AND NOT EXISTS (
                SELECT 1 FROM anthropic_batch_items WHERE batch_id = $1 AND outcome IS NULL
            )",
        )
        .bind(id)
        .bind(ended_at)
        .execute(&self.pool)
        .await
        .map_err(db_error)?;
        if completed.rows_affected() == 0 {
            return Err(GatewayError::Upstream(
                "Anthropic batch results ended with missing items".to_owned(),
            ));
        }
        Ok(())
    }
}

/// An operator can make budgets add up every turn again.
macro_rules! sums_every_turn {
    () => {
        "CASE WHEN EXISTS (SELECT FROM budget_sums WHERE source = 'turns') THEN "
    };
}

/// All spend of one key, with estimates where the cost is unknown, since the UTC day that `since` starts, plus its unsettled batches.
pub(crate) async fn budget_debit_since<'a>(
    executor: impl Executor<'a, Database = Postgres>,
    key: Uuid,
    since: DateTime<Utc>,
) -> Result<f64, GatewayError> {
    sqlx::query_scalar(
        concat!("SELECT (COALESCE(", sums_every_turn!(), "
             (SELECT SUM(cost_usd::numeric + open_estimate_usd(cost_basis, estimated_cost_usd)) FROM spend_events
              WHERE virtual_key_id = $1 AND created_at >= $2)
           ELSE
             (SELECT SUM(cost_usd + estimated_usd) FROM spend_daily_totals
              WHERE virtual_key_id = $1 AND day >= ($2 AT TIME ZONE 'UTC')::date)
           END, 0) +
           COALESCE((SELECT SUM(item.reserved_cost_usd) FROM anthropic_batch_items item
                     JOIN anthropic_batches batch ON batch.id = item.batch_id
                      WHERE batch.virtual_key_id = $1 AND batch.released_at IS NULL AND item.outcome IS NULL), 0)
       )::DOUBLE PRECISION"),
    )
    .bind(key)
    .bind(since)
    .fetch_one(executor)
    .await
    .map_err(db_error)
}

/// API spend across keys since the UTC day that `since` starts, plus batches admitted but not
/// settled, for one provider or all of them.
pub(crate) async fn shared_debit_since<'a>(
    executor: impl Executor<'a, Database = Postgres>,
    provider: Option<Provider>,
    since: DateTime<Utc>,
) -> Result<f64, GatewayError> {
    sqlx::query_scalar(concat!(
        "SELECT (COALESCE(",
        sums_every_turn!(),
        "
             (SELECT SUM(cost_usd::numeric + open_estimate_usd(cost_basis, estimated_cost_usd)) FROM counted_spend
              WHERE billing_mode = 'api' AND created_at >= $2
                AND ($1::text IS NULL OR provider = $1))
           ELSE
             (SELECT SUM(cost_usd + estimated_usd) FROM spend_daily_totals
              WHERE billing_mode = 'api' AND day >= ($2 AT TIME ZONE 'UTC')::date
                AND ($1::text IS NULL OR provider = $1))
           END, 0) +
           COALESCE((SELECT SUM(item.reserved_cost_usd) FROM anthropic_batch_items item
                     JOIN anthropic_batches batch ON batch.id = item.batch_id
                     WHERE COALESCE($1, 'anthropic') = 'anthropic'
                       AND batch.released_at IS NULL AND item.outcome IS NULL), 0)
       )::DOUBLE PRECISION"
    ))
    .bind(provider.map(Provider::as_str))
    .bind(since)
    .fetch_one(executor)
    .await
    .map_err(db_error)
}

/// Closed-day provider bills plus unbilled provider-reported calls and open reservations.
pub(crate) async fn provider_budget_debit_since<'a>(
    executor: impl Executor<'a, Database = Postgres>,
    provider: Provider,
    account: &str,
    since: DateTime<Utc>,
) -> Result<f64, GatewayError> {
    sqlx::query_scalar(
        "WITH billed AS MATERIALIZED (
            SELECT day, billed_usd FROM provider_billed_daily
            WHERE provider = $1 AND account_id = $2 AND day >= ($3 AT TIME ZONE 'UTC')::date AND is_complete
         ) SELECT GREATEST(0, COALESCE((SELECT SUM(billed_usd) FROM billed), 0) +
            COALESCE((SELECT SUM(cost_usd) FROM spend_events
                WHERE provider = $1 AND billing_mode = 'api' AND created_at >= $3
                  AND cost_basis = 'provider_reported'
                  AND NOT EXISTS (SELECT 1 FROM billed WHERE billed.day = (created_at AT TIME ZONE 'UTC')::date)), 0)) +
            COALESCE((SELECT SUM(item.reserved_cost_usd) FROM anthropic_batch_items item
                JOIN anthropic_batches batch ON batch.id = item.batch_id
                WHERE $1 = 'anthropic' AND batch.released_at IS NULL AND item.outcome IS NULL), 0)",
    )
    .bind(provider.as_str())
    .bind(account)
    .bind(since)
    .fetch_one(executor)
    .await
    .map_err(db_error)
}

/// Estimated part of a budget's debit from daily totals (explains debit without blocking).
pub(crate) async fn estimated_since(
    pool: &PgPool,
    key: Option<Uuid>,
    provider: Option<Provider>,
    since: DateTime<Utc>,
) -> Result<f64, GatewayError> {
    const SQL: &str = "SELECT COALESCE(SUM(estimated_usd), 0)::DOUBLE PRECISION FROM spend_daily_totals WHERE CASE WHEN $1::uuid IS NULL THEN billing_mode = 'api' ELSE virtual_key_id = $1 END AND ($2::text IS NULL OR provider = $2) AND day >= ($3 AT TIME ZONE 'UTC')::date";
    sqlx::query_scalar(SQL)
        .bind(key)
        .bind(provider.map(Provider::as_str))
        .bind(since)
        .fetch_one(pool)
        .await
        .map_err(db_error)
}

/// What batches admitted but not settled may still cost, for one key or for all of them.
pub(crate) async fn reserved_usd(pool: &PgPool, key: Option<Uuid>) -> Result<f64, GatewayError> {
    sqlx::query_scalar(
        "SELECT COALESCE(SUM(item.reserved_cost_usd), 0)::DOUBLE PRECISION
         FROM anthropic_batch_items item JOIN anthropic_batches batch ON batch.id = item.batch_id
         WHERE ($1::uuid IS NULL OR batch.virtual_key_id = $1)
           AND batch.released_at IS NULL AND item.outcome IS NULL",
    )
    .bind(key)
    .fetch_one(pool)
    .await
    .map_err(db_error)
}

fn require_batch(updated: u64) -> Result<(), GatewayError> {
    if updated != 1 {
        return Err(GatewayError::Storage(
            "Anthropic batch reservation changed before update".to_owned(),
        ));
    }
    Ok(())
}

fn db_error(err: sqlx::Error) -> GatewayError {
    map_sqlx_err("Anthropic batch ledger", err)
}

#[cfg(all(test, feature = "postgres-tests"))]
mod tests;
