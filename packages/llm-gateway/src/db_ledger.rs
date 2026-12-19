//! [`SpendLedger`] for the PostgreSQL and in-memory stores, plus the `spend_events` and
//! `trace_archive_index` writes shared with [`GatewayStore`](crate::types::GatewayStore).

use crate::db::{MemoryStore, PostgresStore, map_sqlx_err, u64_to_i64};
use crate::types::{
    DailySpendRow, GatewayError, SpendEventRecord, SpendLedger, TraceArchiveRow, TraceImportOutcome,
};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use sqlx::postgres::{PgArguments, PgRow};
use sqlx::query::Query;
use sqlx::{Postgres, Row};
use std::collections::BTreeMap;

macro_rules! insert_spend_event_sql {
    () => {
        "INSERT INTO spend_events \
         (id, virtual_key_id, caller, host, billing_mode, provider, model, \
          input_tokens, cached_input_tokens, cache_read_tokens, cache_write_tokens, \
          output_tokens, reasoning_tokens, cost_usd, status_code, duration_ms, created_at, \
          launch_id, hc_terminal, agent_key, session_id, trace_id) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, \
                 $18, $19, $20, $21, $22)"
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
}

macro_rules! upsert_trace_archive_sql {
    () => {
        "INSERT INTO trace_archive_index \
         (trace_id, span_id, parent_span_id, billing_mode, provider, model, caller, host, \
          session_id, launch_id, hc_terminal, agent_key, subject_kind, subject_id, \
          archive_bucket, archive_key, sha256, compressed_bytes, uncompressed_bytes, \
          input_tokens, output_tokens, cost_usd, status_code, started_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, \
                 $17, $18, $19, $20, $21, $22, $23, $24) \
         ON CONFLICT (trace_id, span_id) DO UPDATE \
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
             status_code = EXCLUDED.status_code"
    };
}

pub(crate) const UPSERT_TRACE_ARCHIVE_SQL: &str = upsert_trace_archive_sql!();
/// `xmax = 0` only for a row this statement inserted, so it distinguishes insert from update.
const UPSERT_TRACE_ARCHIVE_RETURNING_INSERTED_SQL: &str = concat!(
    upsert_trace_archive_sql!(),
    " RETURNING (xmax = 0) AS inserted"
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
    })
}

#[async_trait]
impl SpendLedger for PostgresStore {
    async fn daily_spend(
        &self,
        since: DateTime<Utc>,
        until: DateTime<Utc>,
    ) -> Result<Vec<DailySpendRow>, GatewayError> {
        let rows = sqlx::query(
            "SELECT to_char(date_trunc('day', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day, \
             provider, billing_mode, \
             COALESCE(SUM(cost_usd), 0.0)::DOUBLE PRECISION AS cost_usd, \
             COALESCE(SUM(input_tokens), 0)::BIGINT AS input_tokens, \
             COALESCE(SUM(output_tokens), 0)::BIGINT AS output_tokens, \
             COUNT(*)::BIGINT AS request_count \
             FROM spend_events \
             WHERE created_at >= $1 AND created_at < $2 \
             GROUP BY 1, provider, billing_mode \
             ORDER BY day, provider, billing_mode",
        )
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
            let upserted = upsert_trace_archive(UPSERT_TRACE_ARCHIVE_RETURNING_INSERTED_SQL, trace)
                .fetch_one(&mut *tx)
                .await
                .map_err(|err| map_sqlx_err("import_legacy_traces upsert", err))?;
            let inserted: bool = upserted.try_get("inserted").map_err(|err| {
                GatewayError::Storage(format!("decode trace upsert outcome: {err}"))
            })?;
            if !inserted {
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
            });
            entry.cost_usd += ev.cost_usd;
            entry.input_tokens = entry
                .input_tokens
                .saturating_add(u64_to_i64(ev.usage.input_tokens));
            entry.output_tokens = entry
                .output_tokens
                .saturating_add(u64_to_i64(ev.usage.output_tokens));
            entry.request_count = entry.request_count.saturating_add(1);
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
            if guard.traces.insert(key, trace).is_some() {
                outcome.updated_traces += 1;
                continue;
            }
            outcome.inserted_traces += 1;
            if !guard.spend_events.iter().any(|e| e.id == spend.id) {
                guard.spend_events.push(spend);
                outcome.inserted_spend_events += 1;
            }
        }
        Ok(outcome)
    }
}
