//! [`SpendLedger`] for the PostgreSQL and in-memory stores, plus the `spend_events` and
//! `trace_archive_index` writes shared with [`GatewayStore`](crate::types::GatewayStore).

use crate::db::{MemoryStore, PostgresStore, map_sqlx_err, u64_to_i64};
use crate::types::{
    BillingMode, CostBasis, DailySpendRow, GatewayError, Provider, QuotaSnapshot, SpendEventRecord,
    SpendLedger, TraceArchiveRow, TraceImportOutcome,
};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use sqlx::postgres::{PgArguments, PgRow};
use sqlx::query::Query;
use sqlx::{Postgres, Row};
use std::collections::BTreeMap;
use std::collections::hash_map::Entry;

macro_rules! unpriced_request_count_sql {
    () => {
        "COUNT(*) FILTER (WHERE cost_basis = 'unknown' OR
          (cost_basis IS NULL AND cost_usd = 0.0 AND (input_tokens > 0 OR cached_input_tokens > 0
           OR cache_read_tokens > 0 OR cache_write_tokens > 0 OR output_tokens > 0
           OR reasoning_tokens > 0)))::BIGINT AS unpriced_request_count"
    };
}
pub(crate) use unpriced_request_count_sql;

macro_rules! insert_spend_event_sql {
    () => {
        "INSERT INTO spend_events \
         (id, virtual_key_id, caller, host, billing_mode, provider, model, \
          input_tokens, cached_input_tokens, cache_read_tokens, cache_write_tokens, \
          output_tokens, reasoning_tokens, cost_usd, status_code, duration_ms, created_at, \
          launch_id, hc_terminal, agent_key, session_id, trace_id, cost_basis) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, \
                 $18, $19, $20, $21, $22, $23)"
    };
}

const INSERT_SPEND_EVENT_SQL: &str = insert_spend_event_sql!();
const INSERT_SPEND_EVENT_IGNORE_DUPLICATE_SQL: &str =
    concat!(insert_spend_event_sql!(), " ON CONFLICT (id) DO NOTHING");

/// Build a `spend_events` insert. `ignore_duplicate` makes a re-sent event id a no-op.
pub(crate) fn insert_spend_event<'q>(
    event: &SpendEventRecord,
    ignore_duplicate: bool,
) -> Query<'q, Postgres, PgArguments> {
    let sql = if ignore_duplicate {
        INSERT_SPEND_EVENT_IGNORE_DUPLICATE_SQL
    } else {
        INSERT_SPEND_EVENT_SQL
    };
    sqlx::query(sql)
        .bind(event.id)
        .bind(event.virtual_key_id)
        .bind(event.caller.clone())
        .bind(event.host.clone())
        .bind(event.billing_mode.as_str())
        .bind(event.provider.as_str())
        .bind(event.model.clone())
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
        .bind(event.launch_id.clone())
        .bind(event.hc_terminal.clone())
        .bind(event.agent_key.clone())
        .bind(event.session_id.clone())
        .bind(event.trace_id.clone())
        .bind(event.cost_basis.map(CostBasis::as_str))
}

macro_rules! insert_trace_archive_sql {
    () => {
        "INSERT INTO trace_archive_index \
         (trace_id, span_id, parent_span_id, billing_mode, provider, model, caller, host, \
          session_id, launch_id, hc_terminal, agent_key, subject_kind, subject_id, \
          archive_bucket, archive_key, sha256, compressed_bytes, uncompressed_bytes, \
          input_tokens, output_tokens, cost_usd, status_code, started_at, \
          cost_basis, cost_basis_model) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, \
                 $17, $18, $19, $20, $21, $22, $23, $24, $25, $26)"
    };
}

pub(crate) const UPSERT_TRACE_ARCHIVE_SQL: &str = concat!(
    insert_trace_archive_sql!(),
    " ON CONFLICT (trace_id, span_id) DO UPDATE \
         SET launch_id = COALESCE(EXCLUDED.launch_id, trace_archive_index.launch_id), \
             hc_terminal = COALESCE(EXCLUDED.hc_terminal, trace_archive_index.hc_terminal), \
             agent_key = COALESCE(EXCLUDED.agent_key, trace_archive_index.agent_key), \
             archive_bucket = EXCLUDED.archive_bucket, \
             archive_key = EXCLUDED.archive_key, \
             sha256 = EXCLUDED.sha256, \
             compressed_bytes = EXCLUDED.compressed_bytes, \
             uncompressed_bytes = EXCLUDED.uncompressed_bytes, \
             input_tokens = EXCLUDED.input_tokens, \
             output_tokens = EXCLUDED.output_tokens, \
             cost_usd = EXCLUDED.cost_usd, \
             cost_basis = EXCLUDED.cost_basis, \
             cost_basis_model = EXCLUDED.cost_basis_model, \
             status_code = EXCLUDED.status_code"
);

const INSERT_LEGACY_TRACE_SQL: &str = concat!(
    insert_trace_archive_sql!(),
    " ON CONFLICT (trace_id, span_id) DO NOTHING"
);

pub(crate) fn upsert_trace_archive<'q>(
    sql: &'static str,
    row: &TraceArchiveRow,
) -> Query<'q, Postgres, PgArguments> {
    sqlx::query(sql)
        .bind(row.trace_id.clone())
        .bind(row.span_id.clone())
        .bind(row.parent_span_id.clone())
        .bind(row.billing_mode.as_str())
        .bind(row.provider.as_str())
        .bind(row.model.clone())
        .bind(row.caller.clone())
        .bind(row.host.clone())
        .bind(row.session_id.clone())
        .bind(row.launch_id.clone())
        .bind(row.hc_terminal.clone())
        .bind(row.agent_key.clone())
        .bind(row.subject_kind.clone())
        .bind(row.subject_id.clone())
        .bind(row.archive_bucket.clone())
        .bind(row.archive_key.clone())
        .bind(row.sha256.clone())
        .bind(row.compressed_bytes)
        .bind(row.uncompressed_bytes)
        .bind(row.input_tokens)
        .bind(row.output_tokens)
        .bind(row.cost_usd)
        .bind(row.status_code)
        .bind(row.started_at)
        .bind(row.cost_basis.map(CostBasis::as_str))
        .bind(row.cost_basis_model.clone())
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

pub(crate) fn row_to_trace(row: &PgRow) -> Result<TraceArchiveRow, GatewayError> {
    let decode = |column, err| GatewayError::Storage(format!("decode {column}: {err}"));
    let basis: Option<&str> = row
        .try_get("cost_basis")
        .map_err(|err| decode("cost_basis", err))?;
    Ok(TraceArchiveRow {
        trace_id: row
            .try_get("trace_id")
            .map_err(|err| decode("trace_id", err))?,
        span_id: row
            .try_get("span_id")
            .map_err(|err| decode("span_id", err))?,
        parent_span_id: row
            .try_get("parent_span_id")
            .map_err(|err| decode("parent_span_id", err))?,
        billing_mode: parse_billing_mode(
            row.try_get("billing_mode")
                .map_err(|err| decode("billing_mode", err))?,
        )?,
        provider: Provider::parse(
            row.try_get("provider")
                .map_err(|err| decode("provider", err))?,
        )?,
        model: row.try_get("model").map_err(|err| decode("model", err))?,
        caller: row.try_get("caller").map_err(|err| decode("caller", err))?,
        host: row.try_get("host").map_err(|err| decode("host", err))?,
        session_id: row
            .try_get("session_id")
            .map_err(|err| decode("session_id", err))?,
        subject_kind: row
            .try_get("subject_kind")
            .map_err(|err| decode("subject_kind", err))?,
        subject_id: row
            .try_get("subject_id")
            .map_err(|err| decode("subject_id", err))?,
        archive_bucket: row
            .try_get("archive_bucket")
            .map_err(|err| decode("archive_bucket", err))?,
        archive_key: row
            .try_get("archive_key")
            .map_err(|err| decode("archive_key", err))?,
        sha256: row.try_get("sha256").map_err(|err| decode("sha256", err))?,
        compressed_bytes: row
            .try_get("compressed_bytes")
            .map_err(|err| decode("compressed_bytes", err))?,
        uncompressed_bytes: row
            .try_get("uncompressed_bytes")
            .map_err(|err| decode("uncompressed_bytes", err))?,
        input_tokens: row
            .try_get("input_tokens")
            .map_err(|err| decode("input_tokens", err))?,
        output_tokens: row
            .try_get("output_tokens")
            .map_err(|err| decode("output_tokens", err))?,
        cost_usd: row
            .try_get("cost_usd")
            .map_err(|err| decode("cost_usd", err))?,
        cost_basis: basis.map(CostBasis::parse_stored).transpose()?,
        cost_basis_model: row
            .try_get("cost_basis_model")
            .map_err(|err| decode("cost_basis_model", err))?,
        status_code: row
            .try_get("status_code")
            .map_err(|err| decode("status_code", err))?,
        started_at: row
            .try_get("started_at")
            .map_err(|err| decode("started_at", err))?,
    })
}

fn row_to_daily_spend(row: &PgRow) -> Result<DailySpendRow, GatewayError> {
    let decode = |column: &str, err: sqlx::Error| {
        GatewayError::Storage(format!("decode daily spend {column}: {err}"))
    };
    Ok(DailySpendRow {
        day: row.try_get("day").map_err(|err| decode("day", err))?,
        provider: row
            .try_get("provider")
            .map_err(|err| decode("provider", err))?,
        billing_mode: row
            .try_get("billing_mode")
            .map_err(|err| decode("billing_mode", err))?,
        cost_usd: row
            .try_get("cost_usd")
            .map_err(|err| decode("cost_usd", err))?,
        input_tokens: row
            .try_get("input_tokens")
            .map_err(|err| decode("input_tokens", err))?,
        output_tokens: row
            .try_get("output_tokens")
            .map_err(|err| decode("output_tokens", err))?,
        request_count: row
            .try_get("request_count")
            .map_err(|err| decode("request_count", err))?,
        unpriced_request_count: row
            .try_get("unpriced_request_count")
            .map_err(|err| decode("unpriced_request_count", err))?,
    })
}

#[async_trait]
impl SpendLedger for PostgresStore {
    async fn daily_spend(
        &self,
        since: DateTime<Utc>,
        until: DateTime<Utc>,
    ) -> Result<Vec<DailySpendRow>, GatewayError> {
        let rows = sqlx::query(concat!(
            "SELECT to_char(date_trunc('day', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day, \
             provider, billing_mode, \
             COALESCE(SUM(cost_usd), 0.0)::DOUBLE PRECISION AS cost_usd, \
             COALESCE(SUM(input_tokens), 0)::BIGINT AS input_tokens, \
             COALESCE(SUM(output_tokens), 0)::BIGINT AS output_tokens, \
             COUNT(*)::BIGINT AS request_count, ",
            unpriced_request_count_sql!(),
            " FROM spend_events \
             WHERE created_at >= $1 AND created_at < $2 \
             GROUP BY 1, provider, billing_mode \
             ORDER BY day, provider, billing_mode",
        ))
        .bind(since)
        .bind(until)
        .fetch_all(self.pool())
        .await
        .map_err(|err| map_sqlx_err("daily_spend", err))?;

        rows.iter().map(row_to_daily_spend).collect()
    }

    async fn import_legacy_traces(
        &self,
        rows: Vec<(TraceArchiveRow, SpendEventRecord)>,
    ) -> Result<TraceImportOutcome, GatewayError> {
        let mut tx = self
            .pool()
            .begin()
            .await
            .map_err(|err| map_sqlx_err("import_legacy_traces begin", err))?;
        let mut outcome = TraceImportOutcome::default();

        for (trace, spend) in &rows {
            let inserted = upsert_trace_archive(INSERT_LEGACY_TRACE_SQL, trace)
                .execute(&mut *tx)
                .await
                .map_err(|err| map_sqlx_err("import_legacy_traces insert", err))?;
            if inserted.rows_affected() == 0 {
                outcome.updated_traces += 1;
                continue;
            }
            outcome.inserted_traces += 1;
            let written = insert_spend_event(spend, true)
                .execute(&mut *tx)
                .await
                .map_err(|err| map_sqlx_err("import_legacy_traces spend", err))?;
            outcome.inserted_spend_events += written.rows_affected();
        }

        tx.commit()
            .await
            .map_err(|err| map_sqlx_err("import_legacy_traces commit", err))?;
        Ok(outcome)
    }
}

#[async_trait]
impl SpendLedger for MemoryStore {
    async fn daily_spend(
        &self,
        since: DateTime<Utc>,
        until: DateTime<Utc>,
    ) -> Result<Vec<DailySpendRow>, GatewayError> {
        let guard = self.state.read().await;
        let mut grouped: BTreeMap<(String, &'static str, &'static str), DailySpendRow> =
            BTreeMap::new();

        for ev in guard
            .spend_events
            .iter()
            .filter(|e| e.created_at >= since && e.created_at < until)
        {
            let day = ev.created_at.format("%Y-%m-%d").to_string();
            let key = (day.clone(), ev.provider.as_str(), ev.billing_mode.as_str());
            let entry = grouped.entry(key).or_insert_with(|| DailySpendRow {
                day,
                provider: ev.provider.as_str().to_owned(),
                billing_mode: ev.billing_mode.as_str().to_owned(),
                cost_usd: 0.0,
                input_tokens: 0,
                output_tokens: 0,
                request_count: 0,
                unpriced_request_count: 0,
            });
            entry.cost_usd += ev.cost_usd;
            entry.input_tokens = entry
                .input_tokens
                .saturating_add(u64_to_i64(ev.usage.input_tokens));
            entry.output_tokens = entry
                .output_tokens
                .saturating_add(u64_to_i64(ev.usage.output_tokens));
            entry.request_count = entry.request_count.saturating_add(1);
            entry.unpriced_request_count += i64::from(ev.is_unpriced());
        }

        Ok(grouped.into_values().collect())
    }

    async fn import_legacy_traces(
        &self,
        rows: Vec<(TraceArchiveRow, SpendEventRecord)>,
    ) -> Result<TraceImportOutcome, GatewayError> {
        let mut guard = self.state.write().await;
        let mut outcome = TraceImportOutcome::default();
        for (trace, spend) in rows {
            let key = (trace.trace_id.clone(), trace.span_id.clone());
            let Entry::Vacant(entry) = guard.traces.entry(key) else {
                outcome.updated_traces += 1;
                continue;
            };
            entry.insert(trace);
            outcome.inserted_traces += 1;
            if !guard.spend_events.iter().any(|e| e.id == spend.id) {
                guard.spend_events.push(spend);
                outcome.inserted_spend_events += 1;
            }
        }
        Ok(outcome)
    }
}

pub(crate) async fn upsert_pg_quota_snapshot(
    pool: &sqlx::PgPool,
    snapshot: QuotaSnapshot,
) -> Result<(), GatewayError> {
    let mut tx = pool
        .begin()
        .await
        .map_err(|err| map_sqlx_err("upsert_quota_snapshot begin", err))?;

    if snapshot.windows.is_empty()
        && (snapshot.plan_tier.is_some() || snapshot.credits_balance.is_some())
    {
        sqlx::query(
            "UPDATE subscription_quotas \
             SET plan_tier = COALESCE($1, plan_tier), \
                 credits_balance = COALESCE($2, credits_balance), \
                 updated_at = GREATEST(updated_at, $3) \
             WHERE provider = $4 AND account_key = $5",
        )
        .bind(&snapshot.plan_tier)
        .bind(&snapshot.credits_balance)
        .bind(snapshot.captured_at)
        .bind(snapshot.provider.as_str())
        .bind(&snapshot.account_key)
        .execute(&mut *tx)
        .await
        .map_err(|err| map_sqlx_err("upsert_quota_snapshot metadata", err))?;
    }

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
                 plan_tier = COALESCE(EXCLUDED.plan_tier, subscription_quotas.plan_tier), \
                 credits_balance = COALESCE(EXCLUDED.credits_balance, subscription_quotas.credits_balance), \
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
