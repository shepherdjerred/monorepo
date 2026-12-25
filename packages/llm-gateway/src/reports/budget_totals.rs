//! Whether the daily totals that budgets read equal the sum of the turns.

use super::Reports;
use crate::types::GatewayError;
use serde_json::Value;
use sqlx::QueryBuilder;

impl Reports {
    /// Compare every total with its turns, exactly and as of one moment. It changes nothing.
    pub(crate) async fn check_budget_totals(&self) -> Result<Value, GatewayError> {
        let query = QueryBuilder::new(
            "WITH compared AS ( \
               SELECT day, billing_mode, provider, virtual_key_id, \
                      SUM(turns_usd) AS turns_usd, SUM(total_usd) AS total_usd, \
                      SUM(turns_estimated_usd) AS turns_estimated_usd, \
                      SUM(total_estimated_usd) AS total_estimated_usd \
               FROM ( \
                 SELECT (created_at AT TIME ZONE 'UTC')::date AS day, billing_mode, provider, \
                        virtual_key_id, SUM(cost_usd::numeric) AS turns_usd, 0 AS total_usd, \
                        SUM(open_estimate_usd(cost_basis, estimated_cost_usd)) \
                          AS turns_estimated_usd, 0 AS total_estimated_usd \
                 FROM counted_spend WHERE billing_mode = 'api' OR virtual_key_id IS NOT NULL \
                 GROUP BY 1, 2, 3, 4 \
                 UNION ALL \
                 SELECT day, billing_mode, provider, virtual_key_id, 0, cost_usd, 0, \
                        estimated_usd \
                 FROM spend_daily_totals \
               ) AS sums GROUP BY 1, 2, 3, 4 \
             ), wrong AS ( \
               SELECT day, billing_mode, provider, virtual_key_id, \
                      turns_usd::text AS turns_usd, total_usd::text AS total_usd, \
                      turns_estimated_usd::text AS turns_estimated_usd, \
                      total_estimated_usd::text AS total_estimated_usd \
               FROM compared WHERE turns_usd <> total_usd \
                  OR turns_estimated_usd <> total_estimated_usd \
             ) \
             SELECT jsonb_build_object( \
               'checked', (SELECT COUNT(*) FROM compared), \
               'different', (SELECT COUNT(*) FROM wrong), \
               'examples', (SELECT COALESCE(jsonb_agg(to_jsonb(example)), '[]') FROM ( \
                  SELECT * FROM wrong \
                  ORDER BY day DESC, billing_mode, provider, virtual_key_id LIMIT 50 \
                ) AS example))",
        );
        let mut rows = self.json_rows("check_budget_totals", query).await?;
        rows.pop()
            .ok_or_else(|| GatewayError::Storage("check_budget_totals: no answer".to_owned()))
    }
}
