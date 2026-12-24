use super::sessions::{push_filter, push_window};
use super::{LATENCIES, PROVIDER, Reports, TOTALS, Window};
use crate::db::report_pool::report_error;
use crate::types::{BillingMode, GatewayError, TurnFilter};
use chrono::{DateTime, Duration, Utc};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::QueryBuilder;
use std::collections::HashMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum GroupBy {
    Caller,
    Model,
    Provider,
    VirtualKey,
    Host,
    BillingMode,
    /// One row for all turns, whose percentiles come from the turns themselves.
    Total,
}

impl GroupBy {
    const fn column(self) -> &'static str {
        match self {
            Self::Caller => "caller",
            Self::Model => "model",
            Self::Provider => PROVIDER,
            // A deleted key keeps its row, so every key that was used still has a name.
            Self::VirtualKey => {
                "(SELECT name FROM virtual_keys WHERE virtual_keys.id = virtual_key_id)"
            }
            Self::Host => "host",
            Self::BillingMode => "billing_mode",
            Self::Total => "NULL::text",
        }
    }
}

const DAY: &str = "to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')";
pub(super) const MAX_GROUPS: usize = 5000;

type CacheUse = (
    Option<String>,
    Option<String>,
    String,
    String,
    DateTime<Utc>,
    i64,
    i64,
);

impl Reports {
    /// Usage per group and billing mode, and per UTC day when `daily`. Billing modes stay apart
    /// because a subscription's cost is only an estimate of what the API would have charged. A
    /// total spans both modes, and keeps the two amounts in columns of their own.
    pub(crate) async fn grouped_spend(
        &self,
        window: Window,
        group_by: GroupBy,
        filter: &TurnFilter,
        daily: bool,
    ) -> Result<Vec<Value>, GatewayError> {
        let group = group_by.column();
        let day = if daily { DAY } else { "NULL::text" };
        let is_total = group_by == GroupBy::Total;
        let (mode, groups) = match (is_total, daily) {
            (false, _) => ("billing_mode", " GROUP BY 1, 2, 3"),
            (true, true) => ("NULL::text", " GROUP BY 1"),
            // One row even without turns.
            (true, false) => ("NULL::text", ""),
        };
        let mut builder = QueryBuilder::new(format!(
            "SELECT to_jsonb(report) FROM (SELECT {day} AS day, {group} AS group_value, \
             {mode} AS billing_mode, {TOTALS}, {LATENCIES} FROM spend_events"
        ));
        push_window(&mut builder, window);
        push_filter(&mut builder, filter);
        builder.push(format!(
            "{groups} \
             ORDER BY day, api_cost_usd DESC, subscription_equivalent_usd DESC, group_value \
             LIMIT {MAX_GROUPS} + 1) AS report"
        ));
        let mut rows = self.json_rows("grouped_spend", builder).await?;
        // Part of a report would pass for all of it.
        if rows.len() > MAX_GROUPS {
            return Err(GatewayError::BadRequest(format!(
                "this report has more than {MAX_GROUPS} rows; ask for a shorter window or filter it"
            )));
        }
        let savings = self.cache_savings(window, group, day, filter).await?;
        for row in &mut rows {
            let text = |field: &str| row[field].as_str().map(str::to_owned);
            let (day, group, mode) = (text("day"), text("group_value"), text("billing_mode"));
            let saved = |mode: Option<String>| {
                let key = (day.clone(), group.clone(), mode);
                json!(savings.get(&key).copied().unwrap_or_default())
            };
            if is_total {
                let of = |mode: BillingMode| saved(Some(mode.as_str().to_owned()));
                row["api_cache_savings_usd"] = of(BillingMode::Api);
                row["subscription_cache_savings_usd"] = of(BillingMode::Subscription);
            } else {
                row["cache_savings_usd"] = saved(mode);
            }
            if !daily && let Some(row) = row.as_object_mut() {
                row.remove("day");
            }
        }
        Ok(rows)
    }

    /// What cache reads cost less than plain input at the catalog's standard rates.
    async fn cache_savings(
        &self,
        window: Window,
        group: &str,
        day: &str,
        filter: &TurnFilter,
    ) -> Result<HashMap<(Option<String>, Option<String>, Option<String>), f64>, GatewayError> {
        let mut builder = QueryBuilder::new(format!(
            "SELECT {day}, {group}, billing_mode, COALESCE(cost_basis_model, model), \
             MAX(created_at), \
             SUM(cached_input_tokens - cached_audio_input_tokens)::BIGINT, \
             SUM(cache_read_tokens)::BIGINT \
             FROM spend_events"
        ));
        push_window(&mut builder, window);
        push_filter(&mut builder, filter);
        // Complimentary turns cost nothing with or without a cache. Prices can change between days.
        builder.push(format!(
            " AND complimentary_discount_usd = 0 \
             AND cached_input_tokens + cache_read_tokens > 0 \
             GROUP BY 1, 2, 3, 4, {DAY}"
        ));
        let uses: Vec<CacheUse> = builder
            .build_query_as()
            .fetch_all(&self.pool)
            .await
            .map_err(|err| report_error("cache_savings", err))?;
        let mut savings = HashMap::new();
        for (day, group, mode, model, at, cached_input, cache_read) in uses {
            let Some((input_discount, read_discount)) = self.catalog.cache_discounts(&model, at)
            else {
                continue;
            };
            let saved =
                (cached_input as f64) * input_discount + (cache_read as f64) * read_discount;
            *savings.entry((day, group, Some(mode))).or_default() += saved;
        }
        Ok(savings)
    }

    /// The loaded catalog, and what each model ID was used for in the last 30 days, including
    /// IDs that the catalog does not know.
    pub(crate) async fn catalog(&self, now: DateTime<Utc>) -> Result<Value, GatewayError> {
        let mut builder = QueryBuilder::new(format!(
            "SELECT to_jsonb(report) FROM (SELECT {PROVIDER} AS provider, model, \
             MAX(created_at) AS last_seen_at, {TOTALS}, {LATENCIES} FROM spend_events"
        ));
        push_window(
            &mut builder,
            Window {
                since: now - Duration::days(30),
                until: now,
            },
        );
        builder.push(" GROUP BY 1, 2 ORDER BY request_count DESC, model) AS report");
        let mut observed = self.json_rows("catalog", builder).await?;
        for row in &mut observed {
            let entry = row["model"]
                .as_str()
                .and_then(|id| self.catalog.pricing_entry(id));
            row["catalog_id"] = json!(entry.map(|entry| &entry.id));
        }
        let mut models: Vec<_> = self.catalog.entries().collect();
        models.sort_by_key(|entry| &entry.id);
        Ok(json!({ "models": models, "observed_30d": observed }))
    }
}
