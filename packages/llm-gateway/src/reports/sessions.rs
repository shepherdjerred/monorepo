use super::{PROVIDER, Reports, TOTALS, Window};
use crate::types::{BillingMode, GatewayError, RecordedProvider};
use serde_json::Value;
use sqlx::{Postgres, QueryBuilder};

/// What identifies the session of a turn.
const SESSION_KEY: &str = "COALESCE(session_id, launch_id, trace_id)";

#[derive(Debug, Clone, Default)]
pub(crate) struct SpendFilter {
    pub(crate) provider: Option<RecordedProvider>,
    pub(crate) billing_mode: Option<BillingMode>,
    pub(crate) host: Option<String>,
    pub(crate) caller: Option<String>,
    pub(crate) model: Option<String>,
}

pub(super) fn push_window(builder: &mut QueryBuilder<'_, Postgres>, window: Window) {
    builder
        .push(" WHERE created_at >= ")
        .push_bind(window.since);
    builder.push(" AND created_at < ").push_bind(window.until);
}

impl SpendFilter {
    pub(super) fn push(&self, builder: &mut QueryBuilder<'_, Postgres>) {
        if let Some(provider) = self.provider {
            builder.push(" AND provider = ANY(");
            builder.push_bind(provider.storage_labels()).push(")");
        }
        if let Some(mode) = self.billing_mode {
            builder
                .push(" AND billing_mode = ")
                .push_bind(mode.as_str());
        }
        for (column, value) in [
            ("host", &self.host),
            ("caller", &self.caller),
            ("model", &self.model),
        ] {
            if let Some(value) = value {
                builder.push(format!(" AND {column} = "));
                builder.push_bind(value.clone());
            }
        }
    }
}

impl Reports {
    /// Sessions with turns in the window, latest first. Totals cover those turns only.
    pub(crate) async fn sessions(
        &self,
        window: Window,
        filter: &SpendFilter,
        limit: i64,
    ) -> Result<Vec<Value>, GatewayError> {
        let latest = |column: &str| {
            format!(
                "(array_agg({column} ORDER BY created_at DESC) \
                 FILTER (WHERE {column} IS NOT NULL))[1] AS {column}"
            )
        };
        let mut builder = QueryBuilder::new(format!(
            "SELECT to_jsonb(report) FROM (SELECT {SESSION_KEY} AS session_key, {}, \
             array_agg(DISTINCT model) AS models, array_agg(DISTINCT {PROVIDER}) AS providers, \
             MIN(created_at) AS first_turn_at, MAX(created_at) AS last_turn_at, {TOTALS} \
             FROM spend_events",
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
        filter.push(&mut builder);
        builder.push(format!(
            " AND {SESSION_KEY} IS NOT NULL GROUP BY {SESSION_KEY} \
             ORDER BY last_turn_at DESC LIMIT "
        ));
        builder.push_bind(limit).push(") AS report");
        self.json_rows("sessions", builder).await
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
             gross_catalog_cost_usd, complimentary_discount_usd, created_at \
             FROM spend_events WHERE session_id = "
        ));
        builder.push_bind(session_key);
        builder.push(" OR (session_id IS NULL AND launch_id = ");
        builder.push_bind(session_key);
        builder.push(") OR (session_id IS NULL AND launch_id IS NULL AND trace_id = ");
        builder.push_bind(session_key);
        builder.push(") ORDER BY created_at, id LIMIT ");
        builder.push_bind(limit).push(" OFFSET ").push_bind(offset);
        builder.push(") AS report");
        self.json_rows("session_turns", builder).await
    }
}
