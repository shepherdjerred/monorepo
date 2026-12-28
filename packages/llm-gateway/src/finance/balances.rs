use super::{Finance, decode};
use crate::db::map_sqlx_err;
use crate::db::report_pool::report;
use crate::types::{GatewayError, Provider};
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Source {
    Console,
    Statement,
    ProviderApi,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct NewBalanceSnapshot {
    provider: Provider,
    account_id: String,
    observed_at: DateTime<Utc>,
    through_date: Option<NaiveDate>,
    balance_usd: f64,
    source: Source,
    expires_at: Option<DateTime<Utc>>,
}

impl NewBalanceSnapshot {
    fn validate(&self, now: DateTime<Utc>) -> Result<(), GatewayError> {
        let valid = self.account_id == self.account_id.trim()
            && (1..=200).contains(&self.account_id.chars().count())
            && self.balance_usd.is_finite()
            && self.balance_usd >= 0.0
            && self.observed_at <= now
            && self
                .through_date
                .is_none_or(|day| day < self.observed_at.date_naive())
            && self
                .expires_at
                .is_none_or(|expiry| expiry > self.observed_at);
        if !valid {
            return Err(GatewayError::BadRequest(
                "Balance needs a valid account, nonnegative amount, and a past observation. The covered UTC day must have ended and any expiry must follow the observation.".to_owned(),
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub(crate) struct BalanceSnapshot {
    id: Uuid,
    provider: Provider,
    account_id: String,
    observed_at: DateTime<Utc>,
    through_date: Option<NaiveDate>,
    balance_usd: f64,
    source: Source,
    expires_at: Option<DateTime<Utc>>,
    estimate_usd: Option<f64>,
    difference_usd: Option<f64>,
}

// Only a prior verified balance with the same account and known expiry is an
// opening balance. Compare complete covered UTC days. A missing cost row means
// coverage is unknown. Provider-wide synthetic credits never fund this estimate.
const LATEST_BALANCES_QUERY: &str = "
    WITH latest AS (
      SELECT DISTINCT ON (provider, account_id) *
      FROM provider_balance_snapshots
      ORDER BY provider, account_id, observed_at DESC
    )
    SELECT to_jsonb(latest) || jsonb_build_object(
      'estimate_usd', report.estimate_usd,
      'difference_usd', latest.balance_usd - report.estimate_usd
    )
    FROM latest
    LEFT JOIN LATERAL (
      SELECT previous.balance_usd, previous.through_date
      FROM provider_balance_snapshots previous
      WHERE previous.provider = latest.provider
        AND previous.account_id = latest.account_id
        AND previous.observed_at < latest.observed_at
        AND previous.expires_at = latest.expires_at
        AND previous.through_date BETWEEN latest.through_date - 62 AND latest.through_date - 1
      ORDER BY previous.through_date DESC, previous.observed_at DESC
      LIMIT 1
    ) anchor ON TRUE
    LEFT JOIN LATERAL (
      SELECT CASE WHEN count(*) = latest.through_date - anchor.through_date
          AND bool_and(is_complete)
        THEN GREATEST(0, anchor.balance_usd - sum(GREATEST(billed_usd, 0)))
      END AS estimate_usd
      FROM provider_billed_daily
      WHERE provider = latest.provider AND account_id = latest.account_id
        AND day > anchor.through_date AND day <= latest.through_date
    ) report ON TRUE
    ORDER BY latest.provider, latest.account_id
";

impl Finance {
    pub(crate) async fn latest_balance_snapshots(
        &self,
    ) -> Result<Vec<BalanceSnapshot>, GatewayError> {
        let rows = report(&self.reports, "latest balance snapshots", async |conn| {
            sqlx::query_scalar(LATEST_BALANCES_QUERY)
                .fetch_all(conn)
                .await
        })
        .await?;
        decode("balance snapshot", rows)
    }

    pub(crate) async fn record_balance_snapshot(
        &self,
        input: NewBalanceSnapshot,
        now: DateTime<Utc>,
    ) -> Result<BalanceSnapshot, GatewayError> {
        input.validate(now)?;
        let mut tx = self.store.policy_change().await?;
        let source = match input.source {
            Source::Console => "console",
            Source::Statement => "statement",
            Source::ProviderApi => "provider_api",
        };
        sqlx::query(
            "INSERT INTO provider_balance_snapshots
                (id, provider, account_id, observed_at, through_date, balance_usd, source, expires_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             ON CONFLICT (provider, account_id, observed_at) DO NOTHING",
        )
        .bind(Uuid::new_v4())
        .bind(input.provider.as_str())
        .bind(&input.account_id)
        .bind(input.observed_at)
        .bind(input.through_date)
        .bind(input.balance_usd)
        .bind(source)
        .bind(input.expires_at)
        .execute(&mut *tx)
        .await
        .map_err(|err| map_sqlx_err("insert_balance_snapshot", err))?;
        let row: Value = sqlx::query_scalar(
            "SELECT to_jsonb(s) FROM provider_balance_snapshots s
             WHERE provider = $1 AND account_id = $2 AND observed_at = $3",
        )
        .bind(input.provider.as_str())
        .bind(&input.account_id)
        .bind(input.observed_at)
        .fetch_one(&mut *tx)
        .await
        .map_err(|err| map_sqlx_err("read_balance_snapshot", err))?;
        let snapshot: BalanceSnapshot = serde_json::from_value(row)
            .map_err(|err| GatewayError::Storage(format!("decode balance snapshot: {err}")))?;
        if snapshot.through_date != input.through_date
            || snapshot.balance_usd != input.balance_usd
            || snapshot.source != input.source
            || snapshot.expires_at.map(|at| at.timestamp_micros())
                != input.expires_at.map(|at| at.timestamp_micros())
        {
            return Err(GatewayError::BadRequest(
                "This account already has a different snapshot at that observation time".to_owned(),
            ));
        }
        tx.commit()
            .await
            .map_err(|err| map_sqlx_err("commit_balance_snapshot", err))?;
        Ok(snapshot)
    }
}

#[cfg(all(test, feature = "postgres-tests"))]
mod tests {
    use super::*;
    use crate::admin::tests::test_catalog;
    use crate::anthropic_batch::test_store::IsolatedSchema;
    use crate::finance::BillingReport;
    use serde_json::json;

    #[tokio::test]
    async fn reconciles_only_complete_days_for_the_same_verified_account()
    -> Result<(), Box<dyn std::error::Error>> {
        let schema = IsolatedSchema::create().await?;
        let pool = schema.replica().await?.pool().clone();
        let finance = Finance::new(pool.clone(), pool, test_catalog()?);
        let now = "2025-11-24T00:00:00Z".parse::<DateTime<Utc>>()?;
        let snapshot = |day: u32, usd: f64| {
            serde_json::from_value::<NewBalanceSnapshot>(json!({
                "provider": "openai", "account_id": "p1", "source": "statement",
                "observed_at": format!("2025-11-{:02}T08:00:00Z", day + 1),
                "through_date": format!("2025-11-{day:02}"), "balance_usd": usd,
                "expires_at": "2025-12-01T00:00:00Z"
            }))
        };
        let first = finance
            .record_balance_snapshot(snapshot(20, 50.0)?, now)
            .await?;
        let repeated = finance
            .record_balance_snapshot(snapshot(20, 50.0)?, now)
            .await?;
        assert_eq!(first.id, repeated.id);
        assert!(
            finance
                .record_balance_snapshot(snapshot(20, 51.0)?, now)
                .await
                .is_err()
        );
        finance
            .record_balance_snapshot(snapshot(22, 37.0)?, now)
            .await?;

        let report = |second_day_complete: bool| {
            serde_json::from_value::<BillingReport>(json!({"provider": "openai", "rows": [
                {"day":"2025-11-21","account_id":"p1","account_name":"Gateway","account_status":"active","billed_usd":5,"is_complete":true},
                {"day":"2025-11-22","account_id":"p1","account_name":"Gateway","account_status":"active","billed_usd":7,"is_complete":second_day_complete},
                {"day":"2025-11-22","account_id":"p2","account_name":"Other","account_status":"active","billed_usd":99,"is_complete":true}
            ]}))
        };
        finance.record_billing(&report(false)?).await?;
        assert_eq!(
            finance.latest_balance_snapshots().await?[0].estimate_usd,
            None
        );
        finance.record_billing(&report(true)?).await?;
        finance.record_billing(&report(false)?).await?;
        let balances = finance.latest_balance_snapshots().await?;
        assert_eq!(balances.len(), 1);
        assert_eq!(balances[0].estimate_usd, Some(38.0));
        assert_eq!(balances[0].difference_usd, Some(-1.0));
        Ok(())
    }
}
