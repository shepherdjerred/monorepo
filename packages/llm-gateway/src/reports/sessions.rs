use super::{PROVIDER, Reports, TOTALS, Window};
use crate::db::report_pool;
use crate::db_ledger::unpriced_sql;
use crate::types::{GatewayError, TurnFilter};
use chrono::{DateTime, Utc};
use serde_json::Value;
use sqlx::{Postgres, QueryBuilder};

/// What identifies the session of a turn.
const SESSION_KEY: &str = "COALESCE(session_id, launch_id, trace_id)";

/// The last row of a page of sessions, and the window that all its pages share.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SessionCursor {
    pub(crate) window: Window,
    last_turn_at: DateTime<Utc>,
    /// Orders sessions whose last turns share a timestamp.
    tie: String,
}

impl SessionCursor {
    pub(crate) fn encode(&self) -> String {
        let [since, until, last] = [self.window.since, self.window.until, self.last_turn_at]
            .map(|at| at.timestamp_micros());
        format!("{since}:{until}:{last}:{}", self.tie)
    }

    pub(crate) fn parse(raw: &str) -> Result<Self, GatewayError> {
        let parse = || {
            let mut parts = raw.split(':');
            let mut time = || DateTime::from_timestamp_micros(parts.next()?.parse().ok()?);
            let (since, until, last_turn_at) = (time()?, time()?, time()?);
            let tie = parts.next()?.to_owned();
            parts.next().is_none().then_some(Self {
                window: Window { since, until },
                last_turn_at,
                tie,
            })
        };
        parse().ok_or_else(|| GatewayError::BadRequest(format!("invalid cursor '{raw}'")))
    }
}

pub(super) fn push_window(builder: &mut QueryBuilder<Postgres>, window: Window) {
    builder
        .push(" WHERE created_at >= ")
        .push_bind(window.since);
    builder.push(" AND created_at < ").push_bind(window.until);
}

pub(super) fn push_filter(builder: &mut QueryBuilder<Postgres>, filter: &TurnFilter) {
    filter.push(builder, unpriced_sql!());
}

impl Reports {
    /// Sessions with matching turns in the window, latest first, and where the next page starts.
    /// Totals cover those turns only.
    pub(crate) async fn sessions(
        &self,
        window: Window,
        filter: &TurnFilter,
        limit: i64,
        after: Option<SessionCursor>,
    ) -> Result<(Vec<Value>, Option<SessionCursor>), GatewayError> {
        let latest = |column: &str| {
            format!(
                "(array_agg({column} ORDER BY created_at DESC) \
                 FILTER (WHERE {column} IS NOT NULL))[1] AS {column}"
            )
        };
        let mut builder = QueryBuilder::new(format!(
            "SELECT to_jsonb(report) FROM (SELECT {SESSION_KEY} AS session_key, \
             md5({SESSION_KEY}) AS tie, {}, \
             array_agg(DISTINCT model) AS models, array_agg(DISTINCT {PROVIDER}) AS providers, \
             MIN(created_at) AS first_turn_at, MAX(created_at) AS last_turn_at, {TOTALS} \
             FROM counted_spend",
            [
                "session_id",
                "launch_id",
                "agent_key",
                "hc_terminal",
                "host",
                "caller"
            ]
            .map(latest)
            .join(", "),
        ));
        push_window(&mut builder, window);
        push_filter(&mut builder, filter);
        builder.push(format!(
            " AND {SESSION_KEY} IS NOT NULL GROUP BY {SESSION_KEY}"
        ));
        if let Some(after) = after {
            builder.push(format!(" HAVING (MAX(created_at), md5({SESSION_KEY})) < ("));
            builder.push_bind(after.last_turn_at).push(", ");
            builder.push_bind(after.tie).push(")");
        }
        builder.push(" ORDER BY last_turn_at DESC, tie DESC LIMIT ");
        builder.push_bind(limit).push(") AS report");
        let mut rows = self.json_rows("sessions", builder).await?;
        let is_full = i64::try_from(rows.len()).is_ok_and(|len| len == limit);
        let mut last_tie = None;
        for row in &mut rows {
            last_tie = row.as_object_mut().and_then(|row| row.remove("tie"));
        }
        let next = match (rows.last(), last_tie) {
            (Some(row), Some(Value::String(tie))) if is_full => Some(SessionCursor {
                window,
                last_turn_at: serde_json::from_value(row["last_turn_at"].clone())
                    .map_err(|err| GatewayError::Storage(format!("sessions: {err}")))?,
                tie,
            }),
            _ => None,
        };
        Ok((rows, next))
    }

    /// Every turn of a session, oldest first.
    pub(crate) async fn session_turns(
        &self,
        session_key: &str,
        limit: i64,
        offset: i64,
    ) -> Result<Vec<Value>, GatewayError> {
        let mut builder = QueryBuilder::new(format!(
            "SELECT to_jsonb(report) FROM (SELECT id, trace_id, session_id, launch_id, agent_key, \
             hc_terminal, caller, host, billing_mode, {PROVIDER} AS provider, model, \
             response_model, service_tier, status_code, duration_ms, ttft_ms, fallback_count, \
             input_tokens, cached_input_tokens, cache_read_tokens, cache_write_tokens, \
             output_tokens, reasoning_tokens, cost_usd, cost_basis, cost_basis_model, \
             gross_catalog_cost_usd, complimentary_discount_usd, estimated_cost_usd, created_at, \
             span_id, \
             (SELECT archive_key FROM trace_archive_index trace \
              WHERE trace.trace_id = spend_events.trace_id \
                AND trace.span_id = spend_events.span_id) AS archive_key FROM ("
        ));
        // Each branch reads one index in order. A single condition with OR let PostgreSQL scan all
        // turns by time instead.
        for (nth, (key, others)) in [
            ("session_id", ""),
            ("launch_id", "session_id IS NULL AND "),
            ("trace_id", "session_id IS NULL AND launch_id IS NULL AND "),
        ]
        .into_iter()
        .enumerate()
        {
            let union = if nth == 0 { "" } else { " UNION ALL " };
            builder.push(format!(
                "{union}(SELECT * FROM counted_spend WHERE {others}{key} = "
            ));
            builder.push_bind(session_key);
            builder.push(" ORDER BY created_at, id LIMIT ");
            builder.push_bind(limit.saturating_add(offset)).push(")");
        }
        builder.push(" ORDER BY created_at, id LIMIT ");
        builder.push_bind(limit).push(" OFFSET ").push_bind(offset);
        builder.push(") AS spend_events ORDER BY created_at, id) AS report");
        report_pool::lookup(&self.requests, "session_turns", async |conn| {
            builder.build_query_scalar().fetch_all(conn).await
        })
        .await
    }
}
