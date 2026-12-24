//! Reports over PostgreSQL for the admin API. PostgreSQL builds each row as JSON.

use crate::catalog::ModelCatalog;
use crate::db::report_pool;
use crate::db_ledger::unpriced_request_count_sql;
use crate::types::GatewayError;
use chrono::{DateTime, Utc};
use serde_json::Value;
use sqlx::{PgPool, Postgres, QueryBuilder};
use std::sync::Arc;

mod budget_totals;
mod facets;
pub(crate) mod fleet;
pub(crate) mod sessions;
pub(crate) mod spend;

#[derive(Clone)]
pub(crate) struct Reports {
    pool: PgPool,
    /// For heartbeats and lookups.
    requests: PgPool,
    catalog: Arc<ModelCatalog>,
}

/// From `since` up to but not including `until`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Window {
    pub(crate) since: DateTime<Utc>,
    pub(crate) until: DateTime<Utc>,
}

/// Totals over `spend_events` that several reports share.
///
/// OpenAI counts cache writes within the input total. The others report them beside it.
const TOTALS: &str = concat!(
    "COUNT(*)::BIGINT AS request_count, \
     COUNT(*) FILTER (WHERE status_code >= 400)::BIGINT AS error_count, ",
    unpriced_request_count_sql!(),
    ", COALESCE(SUM(fallback_count), 0)::BIGINT AS fallback_count, \
     COALESCE(SUM(input_tokens), 0)::BIGINT AS input_tokens, \
     COALESCE(SUM(cached_input_tokens), 0)::BIGINT AS cached_input_tokens, \
     COALESCE(SUM(cache_read_tokens), 0)::BIGINT AS cache_read_tokens, \
     COALESCE(SUM(cache_write_tokens), 0)::BIGINT AS cache_write_tokens, \
     COALESCE(SUM(output_tokens), 0)::BIGINT AS output_tokens, \
     COALESCE(SUM(reasoning_tokens), 0)::BIGINT AS reasoning_tokens, \
     (SUM(cached_input_tokens + cache_read_tokens) / NULLIF(SUM(input_tokens + cache_read_tokens \
        + CASE WHEN provider = 'openai' THEN 0 ELSE cache_write_tokens END), 0) \
     )::DOUBLE PRECISION AS cache_hit_rate, \
     COALESCE(SUM(cost_usd) FILTER (WHERE billing_mode = 'api'), 0)::DOUBLE PRECISION \
       AS api_cost_usd, \
     COALESCE(SUM(cost_usd) FILTER (WHERE billing_mode = 'subscription'), 0)::DOUBLE PRECISION \
       AS subscription_equivalent_usd, \
     COALESCE(SUM(complimentary_discount_usd), 0)::DOUBLE PRECISION AS complimentary_discount_usd"
);

const LATENCIES: &str = "percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms) AS duration_ms_p50, \
    percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS duration_ms_p95, \
    percentile_cont(0.5) WITHIN GROUP (ORDER BY ttft_ms) AS ttft_ms_p50, \
    percentile_cont(0.95) WITHIN GROUP (ORDER BY ttft_ms) AS ttft_ms_p95";

/// Both names under which the retired provider's rows were stored.
const PROVIDER: &str = "CASE provider WHEN 'kimi' THEN 'moonshot' ELSE provider END";

impl Reports {
    pub(crate) const fn new(pool: PgPool, requests: PgPool, catalog: Arc<ModelCatalog>) -> Self {
        Self {
            pool,
            requests,
            catalog,
        }
    }

    #[cfg(all(test, feature = "postgres-tests"))]
    pub(crate) const fn pool(&self) -> &PgPool {
        &self.pool
    }

    pub(crate) const fn requests(&self) -> &PgPool {
        &self.requests
    }

    /// Run a query whose only column is `to_jsonb` of a row.
    async fn json_rows(
        &self,
        name: &str,
        mut query: QueryBuilder<'_, Postgres>,
    ) -> Result<Vec<Value>, GatewayError> {
        report_pool::report(&self.pool, name, async |conn| {
            query.build_query_scalar().fetch_all(conn).await
        })
        .await
    }
}

#[cfg(all(test, feature = "postgres-tests"))]
mod tests;
