use crate::db::report_pool::report;
use crate::db::u64_to_i64;
use crate::types::{GatewayError, SpendEventRecord};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::postgres::PgRow;
use sqlx::{PgPool, Postgres, QueryBuilder, Row};
use std::collections::HashMap;

pub const DEFAULT_SESSION_USAGE_LIMIT: i64 = 200;
pub const MAX_SESSION_USAGE_LIMIT: i64 = 500;

/// Filter parameters for [`crate::types::GatewayStore::summarize_session_usage`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionUsageQuery {
    pub launch_ids: Vec<String>,
    pub agent_keys: Vec<String>,
    pub session_ids: Vec<String>,
    pub host: Option<String>,
    pub since: DateTime<Utc>,
    pub limit: i64,
}

impl SessionUsageQuery {
    #[must_use]
    pub fn with_since(since: DateTime<Utc>) -> Self {
        Self {
            launch_ids: Vec::new(),
            agent_keys: Vec::new(),
            session_ids: Vec::new(),
            host: None,
            since,
            limit: DEFAULT_SESSION_USAGE_LIMIT,
        }
    }
}

/// Aggregated LLM usage summary for one attributed agent session or launch.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SessionUsageSummary {
    pub launch_id: Option<String>,
    pub agent_key: Option<String>,
    pub session_id: Option<String>,
    pub host: String,
    pub hc_terminal: Option<String>,
    pub provider: String,
    pub caller: String,
    pub billing_mode: String,
    pub latest_model: String,
    pub turn_count: i64,
    pub input_tokens: i64,
    pub cached_input_tokens: i64,
    pub cache_read_tokens: i64,
    pub cache_write_tokens: i64,
    pub output_tokens: i64,
    pub reasoning_tokens: i64,
    pub cost_usd: f64,
    pub last_turn_at: DateTime<Utc>,
    pub last_trace_id: Option<String>,
}

pub(crate) fn decode_col<'r, T>(row: &'r PgRow, col: &str) -> Result<T, GatewayError>
where
    T: sqlx::Decode<'r, Postgres> + sqlx::Type<Postgres>,
{
    row.try_get(col)
        .map_err(|err| GatewayError::Storage(format!("decode {col}: {err}")))
}

fn push_summarize_session_usage_query(
    builder: &mut QueryBuilder<Postgres>,
    query: &SessionUsageQuery,
) {
    // Single-pass aggregation over `counted_spend`: pack `(created_at UTC, trace_id, id)` into a
    // byte-ordered (`COLLATE "C"`) key so `MAX(...)` picks the latest row per group without
    // materializing a double-referenced CTE or externally sorting every row. `right(..., 36)`
    // extracts the fixed-width UUID tail even if `trace_id` ever contains `chr(31)`.
    builder.push(
        "WITH aggregated AS ( \
           SELECT CASE \
                    WHEN launch_id IS NOT NULL THEN 'launch:' || launch_id \
                    WHEN agent_key IS NOT NULL THEN 'agent:' || agent_key \
                    WHEN session_id IS NOT NULL THEN 'session:' || session_id \
                    ELSE 'terminal:' || host || ':' || hc_terminal \
                  END AS group_key, \
                  COUNT(*)::BIGINT AS turn_count, \
                  COALESCE(SUM(input_tokens), 0)::BIGINT AS input_tokens, \
                  COALESCE(SUM(cached_input_tokens), 0)::BIGINT AS cached_input_tokens, \
                  COALESCE(SUM(cache_read_tokens), 0)::BIGINT AS cache_read_tokens, \
                  COALESCE(SUM(cache_write_tokens), 0)::BIGINT AS cache_write_tokens, \
                  COALESCE(SUM(output_tokens), 0)::BIGINT AS output_tokens, \
                  COALESCE(SUM(reasoning_tokens), 0)::BIGINT AS reasoning_tokens, \
                  COALESCE(SUM(cost_usd), 0.0)::DOUBLE PRECISION AS cost_usd, \
                  MAX(created_at) AS last_turn_at, \
                  MAX(launch_id) AS any_launch_id, \
                  MAX(agent_key) AS any_agent_key, \
                  MAX(session_id) AS any_session_id, \
                  MAX(hc_terminal) AS any_hc_terminal, \
                  right( \
                    MAX( \
                      (to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') \
                       || chr(31) \
                       || CASE WHEN trace_id IS NULL THEN '0' ELSE '1' || trace_id END \
                       || chr(31) \
                       || id::text) COLLATE \"C\" \
                    ), \
                    36 \
                  )::uuid AS latest_id \
           FROM counted_spend \
           WHERE created_at >= ",
    );
    builder.push_bind(query.since);
    builder.push(
        " AND (launch_id IS NOT NULL OR agent_key IS NOT NULL OR session_id IS NOT NULL OR hc_terminal IS NOT NULL)",
    );

    if let Some(ref host) = query.host {
        builder.push(" AND host = ");
        builder.push_bind(host.clone());
    }

    push_identity_filters(builder, query);

    builder.push(" GROUP BY 1 ORDER BY last_turn_at DESC LIMIT ");
    let limit = query.limit.clamp(1, MAX_SESSION_USAGE_LIMIT);
    builder.push_bind(limit);
    builder.push(
        " ) \
          SELECT COALESCE(l.launch_id, a.any_launch_id) AS launch_id, \
                 COALESCE(l.agent_key, a.any_agent_key) AS agent_key, \
                 COALESCE(l.session_id, a.any_session_id) AS session_id, \
                 l.host, \
                 COALESCE(l.hc_terminal, a.any_hc_terminal) AS hc_terminal, \
                 l.provider, l.caller, l.billing_mode, l.model AS latest_model, \
                 a.turn_count, a.input_tokens, a.cached_input_tokens, \
                 a.cache_read_tokens, a.cache_write_tokens, a.output_tokens, \
                 a.reasoning_tokens, a.cost_usd, a.last_turn_at, l.trace_id AS last_trace_id \
          FROM aggregated a \
          JOIN spend_events l ON l.id = a.latest_id \
          ORDER BY a.last_turn_at DESC",
    );
}

pub(crate) async fn summarize_session_usage_pg(
    pool: &PgPool,
    query: SessionUsageQuery,
) -> Result<Vec<SessionUsageSummary>, GatewayError> {
    let mut builder: QueryBuilder<Postgres> = QueryBuilder::new("");
    push_summarize_session_usage_query(&mut builder, &query);

    let rows = report(pool, "summarize_session_usage", async |conn| {
        builder.build().fetch_all(conn).await
    })
    .await?;

    rows.iter().map(row_to_session_usage).collect()
}

fn push_identity_filters(builder: &mut QueryBuilder<Postgres>, query: &SessionUsageQuery) {
    let has_any = !query.launch_ids.is_empty()
        || !query.agent_keys.is_empty()
        || !query.session_ids.is_empty();
    if !has_any {
        return;
    }
    builder.push(" AND (");
    let mut sep = false;
    for (col, vals) in [
        ("launch_id", &query.launch_ids),
        ("agent_key", &query.agent_keys),
        ("session_id", &query.session_ids),
    ] {
        if vals.is_empty() {
            continue;
        }
        if sep {
            builder.push(" OR ");
        }
        builder.push(col);
        builder.push(" = ANY(");
        builder.push_bind(vals.clone());
        builder.push(")");
        sep = true;
    }
    builder.push(")");
}

fn row_to_session_usage(row: &PgRow) -> Result<SessionUsageSummary, GatewayError> {
    Ok(SessionUsageSummary {
        launch_id: decode_col(row, "launch_id")?,
        agent_key: decode_col(row, "agent_key")?,
        session_id: decode_col(row, "session_id")?,
        host: decode_col(row, "host")?,
        hc_terminal: decode_col(row, "hc_terminal")?,
        provider: decode_col(row, "provider")?,
        caller: decode_col(row, "caller")?,
        billing_mode: decode_col(row, "billing_mode")?,
        latest_model: decode_col(row, "latest_model")?,
        turn_count: decode_col(row, "turn_count")?,
        input_tokens: decode_col(row, "input_tokens")?,
        cached_input_tokens: decode_col(row, "cached_input_tokens")?,
        cache_read_tokens: decode_col(row, "cache_read_tokens")?,
        cache_write_tokens: decode_col(row, "cache_write_tokens")?,
        output_tokens: decode_col(row, "output_tokens")?,
        reasoning_tokens: decode_col(row, "reasoning_tokens")?,
        cost_usd: decode_col(row, "cost_usd")?,
        last_turn_at: decode_col(row, "last_turn_at")?,
        last_trace_id: decode_col(row, "last_trace_id")?,
    })
}

pub(crate) fn summarize_session_usage_mem(
    events: &[SpendEventRecord],
    query: SessionUsageQuery,
) -> Vec<SessionUsageSummary> {
    let mut grouped: HashMap<String, SessionUsageSummary> = HashMap::new();

    for ev in events {
        if !spend_event_matches(ev, &query) {
            continue;
        }
        let Some(group_key) = session_group_key(ev) else {
            continue;
        };

        match grouped.get_mut(&group_key) {
            Some(entry) => merge_into_summary(entry, ev),
            None => {
                grouped.insert(group_key, initial_summary(ev));
            }
        }
    }

    let mut rows: Vec<SessionUsageSummary> = grouped.into_values().collect();
    rows.sort_by_key(|r| std::cmp::Reverse(r.last_turn_at));
    let limit = usize::try_from(query.limit.clamp(1, MAX_SESSION_USAGE_LIMIT)).unwrap_or(200);
    rows.truncate(limit);
    rows
}

fn session_group_key(ev: &SpendEventRecord) -> Option<String> {
    if let Some(id) = ev.launch_id.as_deref() {
        Some(format!("launch:{id}"))
    } else if let Some(id) = ev.agent_key.as_deref() {
        Some(format!("agent:{id}"))
    } else if let Some(id) = ev.session_id.as_deref() {
        Some(format!("session:{id}"))
    } else {
        ev.hc_terminal
            .as_deref()
            .map(|t| format!("terminal:{}:{t}", ev.host))
    }
}

fn spend_event_matches(ev: &SpendEventRecord, q: &SessionUsageQuery) -> bool {
    if ev.created_at < q.since {
        return false;
    }
    if let Some(host) = q.host.as_deref()
        && ev.host != host
    {
        return false;
    }
    let has_id_filter =
        !q.launch_ids.is_empty() || !q.agent_keys.is_empty() || !q.session_ids.is_empty();
    if !has_id_filter {
        return true;
    }
    let matches_launch = ev
        .launch_id
        .as_ref()
        .is_some_and(|l| q.launch_ids.iter().any(|x| x == l));
    let matches_agent = ev
        .agent_key
        .as_ref()
        .is_some_and(|a| q.agent_keys.iter().any(|x| x == a));
    let matches_session = ev
        .session_id
        .as_ref()
        .is_some_and(|s| q.session_ids.iter().any(|x| x == s));
    matches_launch || matches_agent || matches_session
}

fn initial_summary(ev: &SpendEventRecord) -> SessionUsageSummary {
    SessionUsageSummary {
        launch_id: ev.launch_id.clone(),
        agent_key: ev.agent_key.clone(),
        session_id: ev.session_id.clone(),
        host: ev.host.clone(),
        hc_terminal: ev.hc_terminal.clone(),
        provider: ev.provider.as_str().to_owned(),
        caller: ev.caller.clone(),
        billing_mode: ev.billing_mode.as_str().to_owned(),
        latest_model: ev.model.clone(),
        turn_count: 1,
        input_tokens: u64_to_i64(ev.usage.input_tokens),
        cached_input_tokens: u64_to_i64(ev.usage.cached_input_tokens),
        cache_read_tokens: u64_to_i64(ev.usage.cache_read_tokens),
        cache_write_tokens: u64_to_i64(ev.usage.cache_write_tokens),
        output_tokens: u64_to_i64(ev.usage.output_tokens),
        reasoning_tokens: u64_to_i64(ev.usage.reasoning_tokens),
        cost_usd: ev.cost_usd,
        last_turn_at: ev.created_at,
        last_trace_id: ev.trace_id.clone(),
    }
}

fn merge_into_summary(entry: &mut SessionUsageSummary, ev: &SpendEventRecord) {
    entry.turn_count = entry.turn_count.saturating_add(1);
    entry.input_tokens = entry
        .input_tokens
        .saturating_add(u64_to_i64(ev.usage.input_tokens));
    entry.cached_input_tokens = entry
        .cached_input_tokens
        .saturating_add(u64_to_i64(ev.usage.cached_input_tokens));
    entry.cache_read_tokens = entry
        .cache_read_tokens
        .saturating_add(u64_to_i64(ev.usage.cache_read_tokens));
    entry.cache_write_tokens = entry
        .cache_write_tokens
        .saturating_add(u64_to_i64(ev.usage.cache_write_tokens));
    entry.output_tokens = entry
        .output_tokens
        .saturating_add(u64_to_i64(ev.usage.output_tokens));
    entry.reasoning_tokens = entry
        .reasoning_tokens
        .saturating_add(u64_to_i64(ev.usage.reasoning_tokens));
    entry.cost_usd += ev.cost_usd;

    let is_newer = ev.created_at > entry.last_turn_at
        || (ev.created_at == entry.last_turn_at && ev.trace_id > entry.last_trace_id);
    if is_newer {
        entry.last_turn_at = ev.created_at;
        entry.latest_model = ev.model.clone();
        entry.last_trace_id = ev.trace_id.clone();
        entry.host = ev.host.clone();
        entry.provider = ev.provider.as_str().to_owned();
        entry.caller = ev.caller.clone();
        entry.billing_mode = ev.billing_mode.as_str().to_owned();
    }
    for (dst, src) in [
        (&mut entry.launch_id, &ev.launch_id),
        (&mut entry.agent_key, &ev.agent_key),
        (&mut entry.session_id, &ev.session_id),
        (&mut entry.hc_terminal, &ev.hc_terminal),
    ] {
        if src.is_some() && (is_newer || dst.is_none()) {
            *dst = src.clone();
        }
    }
}

#[cfg(test)]
#[path = "db_usage_tests.rs"]
mod tests;
