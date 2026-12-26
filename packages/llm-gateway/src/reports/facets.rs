use super::{PROVIDER, Reports};
use crate::db::traces::push_trace_filters;
use crate::types::{GatewayError, TraceQuery, TurnFilter};
use serde_json::{Map, Value};
use sqlx::QueryBuilder;

/// Clears the filter of the facet itself, so that its other values stay selectable.
type Without = fn(&mut TurnFilter);

const FACETS: [(&str, &str, Without); 7] = [
    ("provider", PROVIDER, |f| f.provider.clear()),
    ("host", "host", |f| f.host.clear()),
    ("billing_mode", "billing_mode", |f| f.billing_mode.clear()),
    ("caller", "caller", |f| f.caller.clear()),
    ("model", "model", |f| f.model.clear()),
    ("status_class", "(status_code / 100)::text || 'xx'", |f| {
        f.status_class.clear();
        (f.status_min, f.status_max) = (None, None);
    }),
    ("cost_basis", "cost_basis", |f| {
        f.cost_basis.clear();
        f.unpriced_only = false;
    }),
];

const VALUES_PER_FACET: i64 = 100;

impl Reports {
    /// For each facet, how many archived turns have each value, most common first. Every filter
    /// applies except the facet's own.
    pub(crate) async fn facets(&self, query: &TraceQuery) -> Result<Value, GatewayError> {
        let mut builder = QueryBuilder::new("SELECT to_jsonb(report) FROM (");
        for (position, (name, value, without)) in FACETS.into_iter().enumerate() {
            if position > 0 {
                builder.push(" UNION ALL ");
            }
            builder.push(format!(
                "(SELECT '{name}' AS facet, {value} AS value, COUNT(*)::BIGINT AS count \
                 FROM trace_archive_index WHERE 1=1"
            ));
            let mut filters = TraceQuery {
                after: None,
                ..query.clone()
            };
            without(&mut filters.filter);
            push_trace_filters(&mut builder, filters);
            builder.push(format!(
                " GROUP BY 2 ORDER BY 3 DESC, 2 LIMIT {VALUES_PER_FACET})"
            ));
        }
        builder.push(") AS report");
        let mut facets: Map<String, Value> = FACETS
            .iter()
            .map(|(name, ..)| ((*name).to_owned(), Value::Array(Vec::new())))
            .collect();
        for mut row in self.json_rows("facets", builder).await? {
            let name = row["facet"].take();
            let facet = name.as_str().and_then(|name| facets.get_mut(name));
            if let (Some(Value::Array(values)), Some(row)) = (facet, row.as_object_mut()) {
                row.remove("facet");
                values.push(Value::Object(std::mem::take(row)));
            }
        }
        Ok(Value::Object(facets))
    }
}
