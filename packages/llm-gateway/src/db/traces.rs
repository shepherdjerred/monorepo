//! The trace index: what was archived, for whom, and what it cost.

use crate::db::report_pool::{lookup, report};
use crate::db_usage::decode_col;
use crate::types::turn_filter::Turn;
use crate::types::{
    BillingMode, CostBasis, GatewayError, RecordedProvider, TraceArchiveRow, TraceQuery,
};
use sqlx::postgres::PgRow;
use sqlx::{AssertSqlSafe, PgPool, Postgres, QueryBuilder};
use std::collections::HashMap;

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
    let billing_mode_raw: String = decode_col(row, "billing_mode")?;
    let provider_raw: String = decode_col(row, "provider")?;
    let cost_basis_raw: Option<String> = decode_col(row, "cost_basis")?;

    Ok(TraceArchiveRow {
        trace_id: decode_col(row, "trace_id")?,
        span_id: decode_col(row, "span_id")?,
        parent_span_id: decode_col(row, "parent_span_id")?,
        billing_mode: parse_billing_mode(&billing_mode_raw)?,
        provider: RecordedProvider::parse(&provider_raw)?,
        model: decode_col(row, "model")?,
        caller: decode_col(row, "caller")?,
        host: decode_col(row, "host")?,
        session_id: decode_col(row, "session_id")?,
        launch_id: decode_col(row, "launch_id")?,
        hc_terminal: decode_col(row, "hc_terminal")?,
        agent_key: decode_col(row, "agent_key")?,
        subject_kind: decode_col(row, "subject_kind")?,
        subject_id: decode_col(row, "subject_id")?,
        archive_bucket: decode_col(row, "archive_bucket")?,
        archive_key: decode_col(row, "archive_key")?,
        sha256: decode_col(row, "sha256")?,
        compressed_bytes: decode_col(row, "compressed_bytes")?,
        uncompressed_bytes: decode_col(row, "uncompressed_bytes")?,
        input_tokens: decode_col(row, "input_tokens")?,
        output_tokens: decode_col(row, "output_tokens")?,
        cost_usd: decode_col(row, "cost_usd")?,
        cost_basis: cost_basis_raw
            .as_deref()
            .map(CostBasis::parse_stored)
            .transpose()?,
        cost_basis_model: decode_col(row, "cost_basis_model")?,
        status_code: decode_col(row, "status_code")?,
        started_at: decode_col(row, "started_at")?,
    })
}

const TRACE_COLUMNS: &str = "trace_id, span_id, parent_span_id, billing_mode, provider, model, \
    caller, host, session_id, launch_id, hc_terminal, agent_key, subject_kind, subject_id, \
    archive_bucket, archive_key, sha256, compressed_bytes, uncompressed_bytes, input_tokens, \
    output_tokens, cost_usd, cost_basis, cost_basis_model, status_code, started_at";

/// A turn that used tokens but has no price. Rows older than cost bases have a NULL basis.
pub(crate) const UNPRICED_TRACE: &str = "(cost_basis = 'unknown' OR (cost_basis IS NULL \
    AND cost_usd = 0 AND (input_tokens > 0 OR output_tokens > 0)))";

const MAX_SPANS: usize = 1000;

/// The first 1,000 indexed spans of one trace, oldest first, and whether it has more.
pub(crate) async fn trace_spans(
    pool: &PgPool,
    trace_id: &str,
) -> Result<(Vec<TraceArchiveRow>, bool), GatewayError> {
    let sql = format!(
        "SELECT {TRACE_COLUMNS} FROM trace_archive_index WHERE trace_id = $1 \
         ORDER BY started_at, span_id LIMIT {}",
        MAX_SPANS + 1
    );
    let rows = lookup(pool, "trace_spans", async |conn| {
        sqlx::query(AssertSqlSafe(sql.clone()))
            .bind(trace_id)
            .fetch_all(conn)
            .await
    })
    .await?;
    let spans: Result<_, _> = rows.iter().take(MAX_SPANS).map(row_to_trace).collect();
    Ok((spans?, rows.len() > MAX_SPANS))
}

pub(crate) async fn query_traces_pg(
    pool: &PgPool,
    query: TraceQuery,
) -> Result<Vec<TraceArchiveRow>, GatewayError> {
    let mut builder: QueryBuilder<Postgres> = QueryBuilder::new(format!(
        "SELECT {TRACE_COLUMNS} FROM trace_archive_index WHERE 1=1"
    ));

    push_trace_filters(&mut builder, query.clone());

    let limit = query.limit.unwrap_or(100).clamp(1, 1000);
    builder.push(" ORDER BY started_at DESC, trace_id DESC, span_id DESC LIMIT ");
    builder.push_bind(limit);

    let rows = report(pool, "query_traces", async |conn| {
        builder.build().fetch_all(conn).await
    })
    .await?;

    rows.iter().map(row_to_trace).collect()
}

pub(crate) fn push_trace_filters(builder: &mut QueryBuilder<Postgres>, query: TraceQuery) {
    query.filter.push(builder, UNPRICED_TRACE);
    for (column, value) in [
        ("session_id", query.session_id),
        ("launch_id", query.launch_id),
        ("agent_key", query.agent_key),
    ] {
        if let Some(value) = value {
            builder.push(format!(" AND {column} = ")).push_bind(value);
        }
    }
    if let Some(since) = query.since {
        builder.push(" AND started_at >= ").push_bind(since);
    }
    if let Some(until) = query.until {
        builder.push(" AND started_at < ").push_bind(until);
    }
    if let Some(after) = query.after {
        builder.push(" AND (started_at, trace_id, span_id) < (");
        builder.push_bind(after.started_at).push(", ");
        builder.push_bind(after.trace_id).push(", ");
        builder.push_bind(after.span_id).push(")");
    }
}

pub(crate) fn query_traces_mem(
    traces: &HashMap<(String, String), TraceArchiveRow>,
    query: TraceQuery,
) -> Vec<TraceArchiveRow> {
    let mut items: Vec<TraceArchiveRow> = traces
        .values()
        .filter(|t| trace_matches(t, &query))
        .cloned()
        .collect();
    items.sort_by(|a, b| page_position(b).cmp(&page_position(a)));
    let limit = usize::try_from(query.limit.unwrap_or(100).clamp(1, 1000)).unwrap_or(100);
    items.truncate(limit);
    items
}

fn trace_matches(t: &TraceArchiveRow, q: &TraceQuery) -> bool {
    let turn = Turn {
        provider: t.provider,
        billing_mode: t.billing_mode,
        host: &t.host,
        caller: &t.caller,
        model: &t.model,
        cost_basis: t.cost_basis,
        status_code: t.status_code,
        is_unpriced: is_unpriced(t),
    };
    let same =
        |wanted: &Option<String>, value: &Option<String>| wanted.is_none() || wanted == value;
    q.filter.matches(&turn)
        && same(&q.session_id, &t.session_id)
        && same(&q.launch_id, &t.launch_id)
        && same(&q.agent_key, &t.agent_key)
        && q.since.is_none_or(|since| t.started_at >= since)
        && q.until.is_none_or(|until| t.started_at < until)
        && q.after.as_ref().is_none_or(|after| {
            page_position(t)
                < (
                    after.started_at.timestamp_micros(),
                    &after.trace_id,
                    &after.span_id,
                )
        })
}

fn page_position(row: &TraceArchiveRow) -> (i64, &String, &String) {
    (
        row.started_at.timestamp_micros(),
        &row.trace_id,
        &row.span_id,
    )
}

fn is_unpriced(row: &TraceArchiveRow) -> bool {
    match row.cost_basis {
        Some(basis) => basis == CostBasis::Unknown,
        None => row.cost_usd == 0.0 && (row.input_tokens > 0 || row.output_tokens > 0),
    }
}
