//! The trace index: what was archived, for whom, and what it cost.

use crate::db_usage::decode_col;
use crate::types::{
    BillingMode, CostBasis, GatewayError, RecordedProvider, TraceArchiveRow, TraceQuery,
};
use sqlx::postgres::PgRow;
use sqlx::{PgPool, Postgres, QueryBuilder};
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

/// Every indexed span of one trace, oldest first.
pub(crate) async fn trace_spans(
    pool: &PgPool,
    trace_id: &str,
) -> Result<Vec<TraceArchiveRow>, GatewayError> {
    sqlx::query(&format!(
        "SELECT {TRACE_COLUMNS} FROM trace_archive_index WHERE trace_id = $1 \
         ORDER BY started_at, span_id"
    ))
    .bind(trace_id)
    .fetch_all(pool)
    .await
    .map_err(|err| GatewayError::Storage(format!("trace_spans: {err}")))?
    .iter()
    .map(row_to_trace)
    .collect()
}

pub(crate) async fn query_traces_pg(
    pool: &PgPool,
    query: TraceQuery,
) -> Result<Vec<TraceArchiveRow>, GatewayError> {
    let mut builder: QueryBuilder<'_, Postgres> = QueryBuilder::new(format!(
        "SELECT {TRACE_COLUMNS} FROM trace_archive_index WHERE 1=1"
    ));

    push_trace_filters(&mut builder, query.clone());

    let limit = query.limit.unwrap_or(100).clamp(1, 1000);
    builder.push(" ORDER BY started_at DESC, trace_id DESC, span_id DESC LIMIT ");
    builder.push_bind(limit);

    let rows = builder
        .build()
        .fetch_all(pool)
        .await
        .map_err(|err| GatewayError::Storage(format!("query_traces: {err}")))?;

    rows.iter().map(row_to_trace).collect()
}

pub(crate) fn push_trace_filters(builder: &mut QueryBuilder<'_, Postgres>, query: TraceQuery) {
    if let Some(provider) = query.provider {
        builder.push(" AND provider = ANY(");
        builder.push_bind(provider.storage_labels()).push(")");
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
    if let Some(launch_id) = query.launch_id {
        builder.push(" AND launch_id = ");
        builder.push_bind(launch_id);
    }
    if let Some(agent_key) = query.agent_key {
        builder.push(" AND agent_key = ");
        builder.push_bind(agent_key);
    }
    if let Some(host) = query.host {
        builder.push(" AND host = ");
        builder.push_bind(host);
    }
    if let Some(model) = query.model {
        builder.push(" AND model = ").push_bind(model);
    }
    if let Some(basis) = query.cost_basis {
        builder.push(" AND cost_basis = ").push_bind(basis.as_str());
    }
    if query.unpriced_only {
        builder.push(" AND ").push(UNPRICED_TRACE);
    }
    if let Some(status) = query.status_min {
        builder.push(" AND status_code >= ").push_bind(status);
    }
    if let Some(status) = query.status_max {
        builder.push(" AND status_code <= ").push_bind(status);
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
    q.provider.is_none_or(|p| t.provider == p)
        && q.billing_mode.is_none_or(|m| t.billing_mode == m)
        && q.caller.as_ref().is_none_or(|c| &t.caller == c)
        && q.session_id
            .as_ref()
            .is_none_or(|s| t.session_id.as_ref() == Some(s))
        && q.launch_id
            .as_ref()
            .is_none_or(|l| t.launch_id.as_ref() == Some(l))
        && q.agent_key
            .as_ref()
            .is_none_or(|a| t.agent_key.as_ref() == Some(a))
        && q.host.as_ref().is_none_or(|h| &t.host == h)
        && q.model.as_ref().is_none_or(|m| &t.model == m)
        && q.cost_basis.is_none_or(|basis| t.cost_basis == Some(basis))
        && (!q.unpriced_only || is_unpriced(t))
        && q.status_min.is_none_or(|status| t.status_code >= status)
        && q.status_max.is_none_or(|status| t.status_code <= status)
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
