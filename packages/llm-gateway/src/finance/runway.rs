//! Organization-wide estimates anchored to an observed balance. Never used for admission.
use super::Finance;
use crate::db::report_pool::report;
use crate::types::GatewayError;
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

// Cost reports contain project/workspace rows. Combine these before applying an
// organization grant. A missing day is unknown, even if other days cost zero.
const QUERY: &str = r"
WITH latest AS (
 SELECT DISTINCT ON (provider) * FROM provider_balance_snapshots
 WHERE account_id='organization' AND observed_at <= $1
 ORDER BY provider, observed_at DESC
), daily AS (
 SELECT provider, day, CASE WHEN bool_and(cost_observed) THEN sum(billed_usd) END AS cost,
   max(updated_at) FILTER (WHERE cost_observed) AS refreshed,
   sum(incentivized_flagship_tokens) AS flagship,
   sum(incentivized_mini_tokens) AS mini,
   sum(incentivized_unclassified_tokens) AS other,
   max(updated_at) FILTER (WHERE incentive_observed) AS incentive_time,
   CASE WHEN bool_and(savings_estimated) FILTER (WHERE incentive_observed)
     THEN sum(incentivized_savings_usd) END AS savings
 FROM provider_billed_daily
 WHERE provider IN ('openai','anthropic') AND day BETWEEN $2::date - 62 AND $2
 GROUP BY provider, day
)
SELECT jsonb_build_object(
 'provider', p.provider, 'observed_at', s.observed_at, 'expires_at', s.expires_at,
 'grant_usd', s.grant_usd, 'included_usd', s.included_usd, 'purchased_usd', s.purchased_usd,
 'daily_spend_usd', w.pace, 'refreshed', w.refreshed, 'debit', w.debit,
 'variance', CASE WHEN w.between_checks IS NOT NULL
    THEN s.included_usd - greatest(0, prev.included_usd - w.between_checks) END,
 'complimentary', CASE WHEN p.provider='openai' AND t.incentive_time IS NOT NULL THEN
  jsonb_build_object('flagship_tokens', t.flagship, 'mini_tokens', t.mini,
    'unclassified_tokens', t.other, 'flagship_limit', p.complimentary_flagship_daily_tokens,
    'mini_limit', p.complimentary_mini_daily_tokens, 'reported_at', t.incentive_time,
    'savings_usd', t.savings) END)
FROM subscription_plans p LEFT JOIN latest s USING(provider)
LEFT JOIN daily t ON t.provider=p.provider AND t.day=$2
LEFT JOIN LATERAL (
 SELECT included_usd, observation_day_cost_usd, (observed_at AT TIME ZONE 'UTC')::date AS first_day
 FROM provider_balance_snapshots
 WHERE provider=s.provider AND account_id=s.account_id AND expires_at=s.expires_at
   AND observed_at<s.observed_at AND included_usd IS NOT NULL
   AND observation_day_cost_usd IS NOT NULL
 ORDER BY observed_at DESC LIMIT 1
) prev ON TRUE
CROSS JOIN LATERAL (
   SELECT (s.observed_at AT TIME ZONE 'UTC')::date AS checked_day
) check_date
CROSS JOIN LATERAL (
   SELECT (s.observed_at AT TIME ZONE 'UTC')::date +
      CASE WHEN s.observation_day_cost_usd IS NULL THEN 1 ELSE 0 END AS start_day
) anchor
CROSS JOIN LATERAL (
 SELECT max(refreshed) AS refreshed,
   CASE WHEN count(cost) FILTER (WHERE day BETWEEN prev.first_day AND checked_day-1)
        = checked_day-prev.first_day
     THEN coalesce(sum(cost) FILTER (WHERE day BETWEEN prev.first_day AND checked_day-1),0)
       + s.observation_day_cost_usd - prev.observation_day_cost_usd END AS between_checks,
   CASE WHEN count(cost) FILTER (WHERE day BETWEEN $2::date-7 AND $2::date-1)=7
     THEN avg(cost) FILTER (WHERE day BETWEEN $2::date-7 AND $2::date-1) END AS pace,
   CASE WHEN count(cost) FILTER (WHERE day >= anchor.start_day) = $2::date-anchor.start_day+1
     THEN greatest(0, sum(cost) FILTER (WHERE day >= anchor.start_day)
       - coalesce(s.observation_day_cost_usd,0)) END AS debit
 FROM daily WHERE provider=p.provider
) w
WHERE p.provider IN ('openai','anthropic') ORDER BY p.provider";

#[derive(Deserialize, Serialize)]
struct Observation {
    provider: String,
    observed_at: Option<DateTime<Utc>>,
    expires_at: Option<DateTime<Utc>>,
    grant_usd: Option<f64>,
    included_usd: Option<f64>,
    purchased_usd: Option<f64>,
    daily_spend_usd: Option<f64>,
    complimentary: Option<Value>,
    #[serde(skip_serializing)]
    refreshed: Option<DateTime<Utc>>,
    #[serde(skip_serializing)]
    debit: Option<f64>,
    #[serde(skip_serializing)]
    variance: Option<f64>,
}

#[derive(Serialize)]
pub(crate) struct Runway {
    #[serde(flatten)]
    observation: Observation,
    estimated_remaining_usd: Option<f64>,
    daily_allowance_usd: Option<f64>,
    depletion_at: Option<DateTime<Utc>>,
    projected_purchased_usd: Option<f64>,
    purchased_used_usd: Option<f64>,
    stale: bool,
    needs_observation: bool,
    at_risk: bool,
}

impl Runway {
    pub(crate) fn signal(&self) -> Value {
        json!({
            "provider": self.observation.provider,
            "at_risk": self.at_risk,
            "stale": self.stale,
            "needs_observation": self.needs_observation,
            "using_purchased": self.purchased_used_usd.is_some_and(|cost| cost>0.0)
        })
    }
}

impl Observation {
    fn project(self, now: DateTime<Utc>) -> Runway {
        let until = self.expires_at.filter(|at| *at > now);
        let days = until.map(|at| (at - now).as_seconds_f64() / 86400.0);
        let active = self.included_usd.filter(|_| days.is_some());
        let stale = self
            .refreshed
            .is_none_or(|at| now - at > Duration::hours(2))
            || self.daily_spend_usd.is_none()
            || (active.is_some() && self.debit.is_none());
        let remaining = active
            .zip(self.debit)
            .map(|(balance, cost)| (balance - cost).max(0.0));
        let allowance = remaining.zip(days).map(|(balance, d)| balance / d);
        let used = active
            .zip(self.debit)
            .zip(self.purchased_usd)
            .map(|((balance, cost), paid)| (cost - balance).clamp(0.0, paid));
        let pace = self.daily_spend_usd.map(|cost| cost.max(0.0));
        let excess = pace
            .zip(allowance)
            .zip(days)
            .map(|((rate, limit), d)| ((rate - limit) * d).max(0.0));
        let projected = excess
            .zip(self.purchased_usd.zip(used))
            .map(|(cost, (paid, spent))| cost.min(paid - spent));
        let depletion_at = remaining
            .zip(pace)
            .zip(days)
            .and_then(|((balance, rate), d)| {
                if balance == 0.0 {
                    Some(now)
                } else if rate * d > balance {
                    now.checked_add_signed(Duration::seconds(
                        (balance / rate * 86400.0).floor() as i64
                    ))
                } else {
                    None
                }
            });
        Runway {
            estimated_remaining_usd: remaining,
            daily_allowance_usd: allowance,
            depletion_at,
            projected_purchased_usd: projected,
            purchased_used_usd: used,
            stale,
            needs_observation: active.is_none()
                || self.purchased_usd.is_none()
                || self
                    .variance
                    .zip(self.grant_usd)
                    .is_some_and(|(delta, grant)| delta.abs() > grant * 0.05),
            at_risk: excess.is_some_and(|cost| cost > 0.0),
            observation: self,
        }
    }
}

impl Finance {
    pub(crate) async fn runway(&self, now: DateTime<Utc>) -> Result<Vec<Runway>, GatewayError> {
        let rows: Vec<Value> = report(&self.reports, "subscription runway", async |conn| {
            sqlx::query_scalar(QUERY)
                .bind(now)
                .bind(now.date_naive())
                .fetch_all(conn)
                .await
        })
        .await?;
        Ok(super::decode::<Observation>("subscription runway", rows)?
            .into_iter()
            .map(|o| o.project(now))
            .collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(feature = "postgres-tests")]
    #[tokio::test]
    async fn postgres_runway_counts_provider_days_once() -> Result<(), Box<dyn std::error::Error>> {
        use crate::admin::tests::test_catalog;
        use crate::anthropic_batch::test_store::IsolatedSchema;
        let schema = IsolatedSchema::create().await?;
        let pool = schema.replica().await?.pool().clone();
        let finance = Finance::new(pool.clone(), pool.clone(), test_catalog()?);
        let now = Utc::now();
        sqlx::query("INSERT INTO provider_billed_daily(provider,day,account_id,account_name,account_status,billed_usd,incentive_observed,incentivized_mini_tokens)
          SELECT 'openai',$1::date-i,'project','demo','active',4,true,100 FROM generate_series(0,7) i")
          .bind(now.date_naive()).execute(&pool).await?;
        let input = serde_json::from_value(
            json!({"provider":"openai","account_id":"organization","observed_at":now,"balance_usd":55.0,"included_usd":50.0,"purchased_usd":5.0,"grant_usd":90.0,"grant_date":now.date_naive(),"source":"console","expires_at":now+Duration::days(20)}),
        )?;
        finance.record_balance_snapshot(input, now).await?;
        let result = finance.runway(now + Duration::seconds(1)).await?;
        let row = result
            .iter()
            .find(|r| r.observation.provider == "openai")
            .ok_or("missing provider")?;
        assert_eq!(row.estimated_remaining_usd, Some(50.0));
        assert_eq!(row.observation.daily_spend_usd, Some(4.0));
        assert!(row.at_risk);
        assert_eq!(json!(row)["complimentary"]["mini_tokens"], 100);
        let partial = serde_json::from_value(json!({"provider":"openai", "rows":[{
            "day":now.date_naive()-Duration::days(1), "account_id":"late",
            "account_name":"Late", "account_status":"active", "billed_usd":0.0,
            "cost_observed":false,"is_complete":false,"incentive_observed":true
        }]}))?;
        finance.record_billing(&partial).await?;
        let result = finance.runway(now + Duration::seconds(1)).await?;
        let row = result
            .iter()
            .find(|r| r.observation.provider == "openai")
            .ok_or("missing provider")?;
        assert!(row.stale);
        assert_eq!(row.observation.daily_spend_usd, None);
        let later = now + Duration::seconds(2);
        let revised = serde_json::from_value(json!({
            "provider":"openai", "account_id":"organization", "observed_at":later,
            "balance_usd":35.0, "included_usd":30.0, "purchased_usd":5.0,
            "grant_usd":90.0, "grant_date":now.date_naive(), "source":"console",
            "expires_at":now+Duration::days(20)
        }))?;
        finance.record_balance_snapshot(revised, later).await?;
        assert!(
            finance
                .runway(later)
                .await?
                .iter()
                .any(|r| r.observation.provider == "openai" && r.needs_observation)
        );
        schema.drop().await?;
        Ok(())
    }
    #[test]
    fn forecast_separates_paid_reserves_and_expires() {
        let now = Utc::now();
        let sample = |debit| Observation {
            provider: "openai".into(),
            observed_at: Some(now),
            expires_at: Some(now + Duration::days(10)),
            grant_usd: Some(100.0),
            included_usd: Some(30.0),
            purchased_usd: Some(7.0),
            daily_spend_usd: Some(4.0),
            complimentary: None,
            refreshed: Some(now),
            variance: None,
            debit,
        };
        let row = sample(Some(10.0)).project(now);
        assert!(row.at_risk);
        assert_eq!(row.daily_allowance_usd, Some(2.0));
        assert_eq!(row.projected_purchased_usd, Some(7.0));
        assert_eq!(row.depletion_at, Some(now + Duration::days(5)));
        assert_eq!(
            sample(Some(34.0)).project(now).purchased_used_usd,
            Some(4.0)
        );
        assert!(sample(None).project(now).stale);
        let expired = sample(Some(40.0)).project(now + Duration::days(10));
        assert!(expired.needs_observation);
        assert_eq!(expired.purchased_used_usd, None);
    }
}
