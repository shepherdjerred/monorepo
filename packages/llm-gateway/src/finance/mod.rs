//! What API and subscription use costs in cash: plans, included credit and provider bills.

use crate::catalog::ModelCatalog;
use crate::db::{PostgresStore, map_sqlx_err};
use crate::types::admin::present;
use crate::types::{GatewayError, Provider};
use chrono::{DateTime, Days, Months, NaiveDate, Utc};
use credits::due_grants;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::PgPool;
use std::sync::Arc;
use uuid::Uuid;

pub(crate) mod backfill;
pub(crate) mod balances;
pub(crate) mod billing_mode;
mod corrections;
mod credits;
pub(crate) mod duplicates;
pub(crate) mod runway;
pub(crate) mod summary;

pub(crate) const MAX_BILLED_ROWS: usize = 5000;

#[derive(Clone)]
pub(crate) struct Finance {
    store: PostgresStore,
    /// For queries over many turns.
    reports: PgPool,
    catalog: Arc<ModelCatalog>,
}

/// A subscription, and the API credit it includes.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct Plan {
    pub(crate) provider: Provider,
    pub(crate) plan_name: String,
    pub(crate) monthly_fee_usd: f64,
    pub(crate) included_api_credit_usd: f64,
    pub(crate) credit_rollover: bool,
    pub(crate) credit_ttl_months: Option<u32>,
    pub(crate) billing_cycle_day: u32,
    pub(crate) complimentary_flagship_daily_tokens: i64,
    pub(crate) complimentary_mini_daily_tokens: i64,
    pub(crate) updated_at: DateTime<Utc>,
}

/// Changes to a plan. An absent field stays as it is. Credit already granted does not change.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PlanPatch {
    plan_name: Option<String>,
    monthly_fee_usd: Option<f64>,
    included_api_credit_usd: Option<f64>,
    credit_rollover: Option<bool>,
    #[serde(default, deserialize_with = "present")]
    credit_ttl_months: Option<Option<u16>>,
    billing_cycle_day: Option<u16>,
    complimentary_flagship_daily_tokens: Option<u32>,
    complimentary_mini_daily_tokens: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum GrantType {
    MonthlySubscription,
    Prepaid,
    Promo,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct Grant {
    pub(crate) id: Uuid,
    pub(crate) provider: Provider,
    pub(crate) grant_type: GrantType,
    pub(crate) amount_usd: f64,
    pub(crate) granted_at: DateTime<Utc>,
    pub(crate) expires_at: Option<DateTime<Utc>>,
    pub(crate) note: String,
}

/// A grant that no plan makes, such as prepaid money or credit from before the gateway kept track.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct NewGrant {
    provider: Provider,
    grant_type: GrantType,
    amount_usd: f64,
    granted_at: Option<DateTime<Utc>>,
    expires_at: Option<DateTime<Utc>>,
    #[serde(default)]
    note: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum AccountStatus {
    Active,
    Archived,
}

/// One account's bill for one UTC day, as the provider reports it.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct BilledDay {
    day: NaiveDate,
    account_id: String,
    account_name: String,
    account_status: AccountStatus,
    /// Cost after the provider's discounts and free daily tokens, before included or prepaid
    /// credit. The gateway applies the credit, so an amount net of it would count it twice.
    billed_usd: f64,
    cost_observed: Option<bool>,
    /// Whether the provider has counted the whole day. Until then the gateway's own cost stands,
    /// because part of a day would look like a cheap one. A later correction replaces the bill.
    is_complete: bool,
    #[serde(default)]
    standard_input_tokens: i64,
    #[serde(default)]
    cached_input_tokens: i64,
    #[serde(default)]
    output_tokens: i64,
    #[serde(default)]
    incentivized_flagship_tokens: i64,
    #[serde(default)]
    incentivized_mini_tokens: i64,
    #[serde(default)]
    incentivized_savings_usd: f64,
    #[serde(default)]
    incentivized_unclassified_tokens: i64,
    #[serde(default)]
    reported_credit_usd: f64,
    #[serde(default)]
    incentive_observed: bool,
    #[serde(default)]
    savings_estimated: bool,
    #[serde(default)]
    incentivized_by_model: std::collections::BTreeMap<String, u64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct BillingReport {
    provider: Provider,
    rows: Vec<BilledDay>,
}

impl BillingReport {
    fn check(&self) -> Result<(), GatewayError> {
        if self.rows.len() > MAX_BILLED_ROWS {
            return Err(GatewayError::BadRequest(format!(
                "at most {MAX_BILLED_ROWS} rows per request"
            )));
        }
        let invalid = self.rows.iter().find(|row| {
            let counts = [
                row.standard_input_tokens,
                row.cached_input_tokens,
                row.output_tokens,
                row.incentivized_flagship_tokens,
                row.incentivized_mini_tokens,
                row.incentivized_unclassified_tokens,
            ];
            row.account_id.trim().is_empty()
                || counts.into_iter().any(|count| count < 0)
                || row.reported_credit_usd < 0.0
                || row.incentivized_savings_usd < 0.0
        });
        let today = Utc::now().date_naive();
        if let Some(row) = self
            .rows
            .iter()
            .find(|row| row.is_complete && row.day >= today)
        {
            return Err(GatewayError::BadRequest(format!(
                "{} is not over in UTC, so its bill cannot be complete",
                row.day
            )));
        }
        match invalid {
            Some(row) => Err(GatewayError::BadRequest(format!(
                "row for {} needs an account_id and token counts >= 0",
                row.day
            ))),
            None => Ok(()),
        }
    }
}

/// `f64` in JSON is always finite, so only the sign needs checking.
fn check_not_negative(name: &str, usd: Option<f64>) -> Result<(), GatewayError> {
    if usd.is_some_and(|usd| usd < 0.0) {
        return Err(GatewayError::BadRequest(format!("{name} must be >= 0")));
    }
    Ok(())
}

/// Decode rows that PostgreSQL returned as JSON.
fn decode<T: serde::de::DeserializeOwned>(
    what: &str,
    rows: Vec<Value>,
) -> Result<Vec<T>, GatewayError> {
    rows.into_iter()
        .map(serde_json::from_value)
        .collect::<Result<_, _>>()
        .map_err(|err| GatewayError::Storage(format!("decode {what}: {err}")))
}

impl Finance {
    pub(crate) const fn new(pool: PgPool, reports: PgPool, catalog: Arc<ModelCatalog>) -> Self {
        Self {
            store: PostgresStore::new(pool),
            reports,
            catalog,
        }
    }

    pub(crate) async fn plans(&self) -> Result<Vec<Plan>, GatewayError> {
        let rows = sqlx::query_scalar(
            "SELECT to_jsonb(plan) FROM subscription_plans plan ORDER BY provider",
        )
        .fetch_all(self.store.pool())
        .await
        .map_err(|err| map_sqlx_err("plans", err))?;
        decode("plan", rows)
    }

    pub(crate) async fn update_plan(
        &self,
        provider: Provider,
        patch: PlanPatch,
    ) -> Result<Plan, GatewayError> {
        check_not_negative("monthly_fee_usd", patch.monthly_fee_usd)?;
        check_not_negative("included_api_credit_usd", patch.included_api_credit_usd)?;
        if patch
            .billing_cycle_day
            .is_some_and(|day| !(1..=28).contains(&day))
        {
            return Err(GatewayError::BadRequest(
                "billing_cycle_day must be from 1 to 28".to_owned(),
            ));
        }
        let months = patch.credit_ttl_months.flatten();
        if months.is_some_and(|months| !(1..=120).contains(&months)) {
            return Err(GatewayError::BadRequest(
                "credit_ttl_months must be from 1 to 120".to_owned(),
            ));
        }
        let db_error = |err| map_sqlx_err("update_plan", err);
        let mut tx = self.store.policy_change().await?;
        let row: Option<Value> = sqlx::query_scalar(
            "UPDATE subscription_plans plan SET \
               plan_name = COALESCE($2, plan_name), \
               monthly_fee_usd = COALESCE($3, monthly_fee_usd), \
               included_api_credit_usd = COALESCE($4, included_api_credit_usd), \
               credit_rollover = COALESCE($5, credit_rollover), \
               credit_ttl_months = CASE WHEN $6 THEN $7 ELSE credit_ttl_months END, \
               billing_cycle_day = COALESCE($8, billing_cycle_day), \
               complimentary_flagship_daily_tokens = \
                 COALESCE($9, complimentary_flagship_daily_tokens), \
               complimentary_mini_daily_tokens = COALESCE($10, complimentary_mini_daily_tokens), \
               updated_at = NOW() \
             WHERE provider = $1 RETURNING to_jsonb(plan)",
        )
        .bind(provider.as_str())
        .bind(patch.plan_name)
        .bind(patch.monthly_fee_usd)
        .bind(patch.included_api_credit_usd)
        .bind(patch.credit_rollover)
        .bind(patch.credit_ttl_months.is_some())
        .bind(months.map(i32::from))
        .bind(patch.billing_cycle_day.map(i32::from))
        .bind(patch.complimentary_flagship_daily_tokens.map(i64::from))
        .bind(patch.complimentary_mini_daily_tokens.map(i64::from))
        .fetch_optional(&mut *tx)
        .await
        .map_err(db_error)?;
        tx.commit().await.map_err(db_error)?;
        decode("plan", row.into_iter().collect())?
            .pop()
            .ok_or_else(|| GatewayError::NotFound(format!("no plan for {}", provider.as_str())))
    }

    pub(crate) async fn grants(&self) -> Result<Vec<Grant>, GatewayError> {
        let rows = sqlx::query_scalar(
            "SELECT to_jsonb(credit) FROM provider_credit_grants credit \
             ORDER BY granted_at DESC, provider, id",
        )
        .fetch_all(self.store.pool())
        .await
        .map_err(|err| map_sqlx_err("grants", err))?;
        decode("grant", rows)
    }

    pub(crate) async fn add_grant(&self, new: NewGrant) -> Result<Grant, GatewayError> {
        let granted_at = new.granted_at.unwrap_or_else(Utc::now);
        if new.grant_type == GrantType::MonthlySubscription {
            return Err(GatewayError::BadRequest(
                "monthly grants come from the plan; use prepaid or promo".to_owned(),
            ));
        }
        if new.amount_usd <= 0.0 {
            return Err(GatewayError::BadRequest(
                "amount_usd must be > 0".to_owned(),
            ));
        }
        if new.expires_at.is_some_and(|expires| expires <= granted_at) {
            return Err(GatewayError::BadRequest(
                "expires_at must be later than granted_at".to_owned(),
            ));
        }
        let grant = Grant {
            id: Uuid::new_v4(),
            provider: new.provider,
            grant_type: new.grant_type,
            amount_usd: new.amount_usd,
            granted_at,
            expires_at: new.expires_at,
            note: new.note,
        };
        self.insert_grants(std::slice::from_ref(&grant)).await?;
        Ok(grant)
    }

    /// A deleted monthly grant returns, on the plan's present terms, unless a later one exists.
    pub(crate) async fn delete_grant(&self, id: Uuid) -> Result<(), GatewayError> {
        let statement = "DELETE FROM provider_credit_grants WHERE id = $1";
        self.store
            .delete_policy(statement, "credit grant", id)
            .await
    }

    async fn insert_grants(&self, grants: &[Grant]) -> Result<(), GatewayError> {
        if grants.is_empty() {
            return Ok(());
        }
        let db_error = |err| map_sqlx_err("insert_grants", err);
        let mut tx = self.store.policy_change().await?;
        // Two replicas may notice a new cycle at once.
        sqlx::query(
            "INSERT INTO provider_credit_grants \
               (id, provider, grant_type, amount_usd, granted_at, expires_at, note) \
             SELECT id, provider, grant_type, amount_usd, granted_at, expires_at, note \
             FROM jsonb_populate_recordset(NULL::provider_credit_grants, $1) \
             ON CONFLICT DO NOTHING",
        )
        .bind(json!(grants))
        .execute(&mut *tx)
        .await
        .map_err(db_error)?;
        tx.commit().await.map_err(db_error)
    }

    /// Record the monthly credit of every cycle that began since the last grant. This runs when
    /// someone reads or reports finances, so it needs no timer.
    async fn grant_monthly_credit(
        &self,
        plans: &[Plan],
        now: DateTime<Utc>,
    ) -> Result<(), GatewayError> {
        let grants = self.grants().await?;
        let mut due = Vec::new();
        for plan in plans
            .iter()
            .filter(|plan| plan.included_api_credit_usd > 0.0)
        {
            // Newest first.
            let last = grants
                .iter()
                .find(|grant| {
                    grant.provider == plan.provider
                        && grant.grant_type == GrantType::MonthlySubscription
                })
                .map(|grant| grant.granted_at);
            for granted_at in due_grants(last, now, plan.billing_cycle_day) {
                let expires_at = if plan.credit_rollover {
                    plan.credit_ttl_months
                        .map(|months| granted_at + Months::new(months))
                } else {
                    Some(granted_at + Months::new(1))
                };
                due.push(Grant {
                    id: Uuid::new_v4(),
                    provider: plan.provider,
                    grant_type: GrantType::MonthlySubscription,
                    amount_usd: plan.included_api_credit_usd,
                    granted_at,
                    expires_at,
                    note: plan.plan_name.clone(),
                });
            }
        }
        self.insert_grants(&due).await
    }

    /// Replace what a provider billed for each reported day and account.
    pub(crate) async fn record_billing(&self, report: &BillingReport) -> Result<u64, GatewayError> {
        report.check()?;
        let written = sqlx::query(
            "INSERT INTO provider_billed_daily (day, provider, account_id, account_name, \
               account_status, billed_usd, is_complete, standard_input_tokens, \
               cached_input_tokens, output_tokens, incentivized_flagship_tokens, \
               incentivized_mini_tokens, incentivized_savings_usd, incentivized_unclassified_tokens, \
               reported_credit_usd, incentive_observed, savings_estimated, incentivized_by_model, cost_observed) \
             SELECT DISTINCT ON (day, account_id) day, $1, account_id, account_name, \
               account_status, billed_usd, is_complete, standard_input_tokens, \
               cached_input_tokens, output_tokens, incentivized_flagship_tokens, \
               incentivized_mini_tokens, incentivized_savings_usd, incentivized_unclassified_tokens, \
               reported_credit_usd, incentive_observed, savings_estimated, incentivized_by_model, COALESCE(cost_observed, TRUE) \
             FROM jsonb_populate_recordset(NULL::provider_billed_daily, $2) \
             ON CONFLICT (provider, day, account_id) DO UPDATE SET \
               account_name = EXCLUDED.account_name, \
               account_status = EXCLUDED.account_status, \
               billed_usd = CASE WHEN EXCLUDED.cost_observed THEN EXCLUDED.billed_usd ELSE provider_billed_daily.billed_usd END, \
               cost_observed = provider_billed_daily.cost_observed OR EXCLUDED.cost_observed, \
               is_complete = EXCLUDED.is_complete, \
               standard_input_tokens = EXCLUDED.standard_input_tokens, \
               cached_input_tokens = EXCLUDED.cached_input_tokens, \
               output_tokens = EXCLUDED.output_tokens, \
               incentivized_flagship_tokens = EXCLUDED.incentivized_flagship_tokens, \
               incentivized_mini_tokens = EXCLUDED.incentivized_mini_tokens, \
               incentivized_savings_usd = EXCLUDED.incentivized_savings_usd, \
               incentivized_unclassified_tokens = EXCLUDED.incentivized_unclassified_tokens, \
               reported_credit_usd = EXCLUDED.reported_credit_usd, \
               incentive_observed = EXCLUDED.incentive_observed, \
               savings_estimated = EXCLUDED.savings_estimated, \
               incentivized_by_model = EXCLUDED.incentivized_by_model, \
               updated_at = NOW() \
             WHERE NOT provider_billed_daily.is_complete OR EXCLUDED.is_complete",
        )
        .bind(report.provider.as_str())
        .bind(json!(report.rows))
        .execute(self.store.pool())
        .await
        .map_err(|err| map_sqlx_err("record_billing", err))?;
        self.grant_monthly_credit(&self.plans().await?, Utc::now())
            .await?;
        Ok(written.rows_affected())
    }
}

/// Whole UTC days, both included.
#[derive(Debug, Clone, Copy)]
pub(crate) struct DaySpan {
    pub(crate) first: NaiveDate,
    pub(crate) last: NaiveDate,
}

impl DaySpan {
    pub(crate) fn new(first: NaiveDate, last: NaiveDate) -> Result<Self, GatewayError> {
        if first > last {
            return Err(GatewayError::BadRequest(
                "since must not be later than until".to_owned(),
            ));
        }
        Ok(Self { first, last })
    }

    fn end(self) -> DateTime<Utc> {
        credits::day_start(self.last) + Days::new(1)
    }

    fn contains(self, day: NaiveDate) -> bool {
        (self.first..=self.last).contains(&day)
    }

    fn days(self) -> f64 {
        (self.end() - credits::day_start(self.first)).num_days() as f64
    }
}

#[cfg(all(test, feature = "postgres-tests"))]
mod tests;
