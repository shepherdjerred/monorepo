use super::credits::{Allocation, Credit, allocate, day_start};
use super::{DaySpan, Finance, Grant, GrantType, Plan};
use crate::db::report_pool::report;
use crate::types::GatewayError;
use chrono::{DateTime, NaiveDate, Utc};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

const DAYS_PER_MONTH: f64 = 365.25 / 12.0;

/// A provider's finances over whole UTC days, or those of all providers together.
#[derive(Debug, Clone, Default, Serialize)]
pub(crate) struct Position {
    /// API use at catalog prices, before complimentary discounts.
    pub(crate) gross_catalog_usd: f64,
    /// What the gateway recorded for API use, after complimentary discounts.
    pub(crate) gateway_api_usd: f64,
    /// As the provider reports it for days with a complete bill, otherwise as the gateway recorded it.
    pub(crate) complimentary_savings_usd: f64,
    /// `null` when no day in the window has a complete bill.
    pub(crate) provider_billed_usd: Option<f64>,
    /// Provider statements for incomplete days, shown separately from reconciled charges.
    pub(crate) provider_reported_usd: Option<f64>,
    /// Billed minus recorded, over the days with a complete bill. Positive is use that bypassed the gateway.
    pub(crate) reconciliation_delta_usd: Option<f64>,
    /// Applied plus remaining.
    pub(crate) included_credit_available_usd: f64,
    pub(crate) included_credit_applied_usd: f64,
    pub(crate) included_credit_remaining_usd: f64,
    pub(crate) purchased_credit_applied_usd: f64,
    pub(crate) purchased_credit_remaining_usd: f64,
    /// API cost that no credit covered.
    pub(crate) net_cash_api_usd: f64,
    /// The monthly fee, prorated to the window.
    pub(crate) subscription_fee_usd: f64,
    /// What the API would have charged for subscription use.
    pub(crate) subscription_api_equiv_usd: f64,
    /// Equivalent value for each dollar of fee. `null` without a fee.
    pub(crate) subscription_roi_multiplier: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct ProviderPosition {
    pub(crate) provider: String,
    #[serde(flatten)]
    pub(crate) position: Position,
    pub(crate) plan: Option<Plan>,
    /// Grants with credit left, soonest to expire first.
    pub(crate) credits: Vec<CreditLeft>,
    pub(crate) complimentary_today: Option<Complimentary>,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct CreditLeft {
    #[serde(flatten)]
    pub(crate) grant: Grant,
    pub(crate) remaining_usd: f64,
}

/// Free tokens used today, as the provider last reported them.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct Complimentary {
    flagship_tokens: i64,
    flagship_limit: i64,
    mini_tokens: i64,
    mini_limit: i64,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct Summary {
    pub(crate) since: NaiveDate,
    /// Included.
    pub(crate) until: NaiveDate,
    pub(crate) total: Position,
    pub(crate) providers: Vec<ProviderPosition>,
}

/// One provider's API cost on one UTC day, and who paid it.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct DailyPosition {
    pub(crate) day: NaiveDate,
    pub(crate) provider: String,
    pub(crate) gateway_api_usd: f64,
    /// `null` until the day's bill is complete.
    pub(crate) provider_billed_usd: Option<f64>,
    pub(crate) is_complete: bool,
    pub(crate) included_credit_applied_usd: f64,
    pub(crate) purchased_credit_applied_usd: f64,
    pub(crate) net_cash_api_usd: f64,
}

/// One provider's day in the gateway's own ledger.
#[derive(Debug, Clone, Copy, Default)]
struct RecordedDay {
    api_usd: f64,
    gross_usd: f64,
    discount_usd: f64,
    subscription_usd: f64,
}

#[derive(Debug, Clone, Copy, Default)]
struct Bill {
    billed_usd: Option<f64>,
    is_complete: bool,
    savings_usd: f64,
    flagship_tokens: i64,
    mini_tokens: i64,
    savings_estimated: bool,
}

#[derive(Debug, Default)]
struct Days {
    recorded: BTreeMap<NaiveDate, RecordedDay>,
    billed: BTreeMap<NaiveDate, Bill>,
}

impl Days {
    /// Bills for days that the provider has counted in full.
    fn complete_bills(&self) -> impl Iterator<Item = (NaiveDate, &Bill)> {
        let bills = self.billed.iter().filter(|(_, bill)| bill.is_complete);
        bills.map(|(day, bill)| (*day, bill))
    }

    /// For elapsed days, prefer provider estimates after complimentary usage. Never
    /// treat an intraday partial report as the full day's cost.
    fn costs(&self, provider: &str, today: NaiveDate) -> BTreeMap<NaiveDate, f64> {
        let recorded = self.recorded.iter().map(|(day, own)| (*day, own.api_usd));
        let billed = self
            .billed
            .iter()
            .filter(|(day, bill)| {
                bill.is_complete || (**day < today && matches!(provider, "openai" | "anthropic"))
            })
            .filter_map(|(day, bill)| bill.billed_usd.map(|cost| (*day, cost)));
        recorded.chain(billed).collect()
    }

    /// Each day of `span` that has turns or a bill.
    fn positions(
        &self,
        span: DaySpan,
        provider: &str,
        costs: &BTreeMap<NaiveDate, f64>,
        allocation: &Allocation,
    ) -> Vec<DailyPosition> {
        let days: BTreeSet<_> = self.recorded.keys().chain(self.billed.keys()).collect();
        days.into_iter()
            .filter(|day| span.contains(**day))
            .map(|day| {
                let own = self.recorded.get(day).copied().unwrap_or_default();
                let bill = self.billed.get(day).filter(|bill| bill.is_complete);
                let cost = costs.get(day).copied().unwrap_or_default();
                let applied = allocation.covered.get(day).copied().unwrap_or_default();
                let purchased = allocation.purchased.get(day).copied().unwrap_or_default();
                DailyPosition {
                    day: *day,
                    provider: provider.to_owned(),
                    gateway_api_usd: own.api_usd,
                    provider_billed_usd: bill.and_then(|bill| bill.billed_usd),
                    is_complete: bill.is_some(),
                    included_credit_applied_usd: applied - purchased,
                    purchased_credit_applied_usd: purchased,
                    net_cash_api_usd: cost - applied,
                }
            })
            .collect()
    }
}

impl Position {
    fn add(&mut self, other: &Self) {
        let sum = |a: Option<f64>, b: Option<f64>| match (a, b) {
            (Some(a), Some(b)) => Some(a + b),
            (a, b) => a.or(b),
        };
        self.gross_catalog_usd += other.gross_catalog_usd;
        self.gateway_api_usd += other.gateway_api_usd;
        self.complimentary_savings_usd += other.complimentary_savings_usd;
        self.provider_billed_usd = sum(self.provider_billed_usd, other.provider_billed_usd);
        self.provider_reported_usd = sum(self.provider_reported_usd, other.provider_reported_usd);
        self.reconciliation_delta_usd = sum(
            self.reconciliation_delta_usd,
            other.reconciliation_delta_usd,
        );
        self.included_credit_available_usd += other.included_credit_available_usd;
        self.included_credit_applied_usd += other.included_credit_applied_usd;
        self.included_credit_remaining_usd += other.included_credit_remaining_usd;
        self.purchased_credit_applied_usd += other.purchased_credit_applied_usd;
        self.purchased_credit_remaining_usd += other.purchased_credit_remaining_usd;
        self.net_cash_api_usd += other.net_cash_api_usd;
        self.subscription_fee_usd += other.subscription_fee_usd;
        self.subscription_api_equiv_usd += other.subscription_api_equiv_usd;
        self.set_roi();
    }

    fn set_roi(&mut self) {
        self.subscription_roi_multiplier = (self.subscription_fee_usd > 0.0)
            .then(|| self.subscription_api_equiv_usd / self.subscription_fee_usd);
    }
}

type RecordedRow = (String, NaiveDate, f64, f64, f64, f64);
type BilledRow = (String, NaiveDate, Option<f64>, bool, f64, i64, i64, bool);

impl Finance {
    /// The days of `span` per provider. Their sums are the figures in [`Finance::summary`].
    pub(crate) async fn daily(
        &self,
        span: DaySpan,
        now: DateTime<Utc>,
    ) -> Result<Vec<DailyPosition>, GatewayError> {
        self.grant_monthly_credit(&self.plans().await?, now).await?;
        let grants = self.grants().await?;
        let mut rows = Vec::new();
        for (provider, days) in self.days(span, &grants).await? {
            let credits: Vec<Credit> = own_grants(&grants, &provider).map(credit).collect();
            let costs = days.costs(&provider, now.date_naive());
            let allocation = allocate(&credits, &costs);
            rows.extend(days.positions(span, &provider, &costs, &allocation));
        }
        // Stable, so that providers stay in order within a day.
        rows.sort_by_key(|row| row.day);
        Ok(rows)
    }

    pub(crate) async fn summary(
        &self,
        span: DaySpan,
        now: DateTime<Utc>,
    ) -> Result<Summary, GatewayError> {
        let plans = self.plans().await?;
        self.grant_monthly_credit(&plans, now).await?;
        let grants = self.grants().await?;
        let mut by_provider = self.days(span, &grants).await?;
        for plan in &plans {
            by_provider
                .entry(plan.provider.as_str().to_owned())
                .or_default();
        }
        let mut total = Position::default();
        let mut providers = Vec::new();
        for (provider, days) in by_provider {
            let plan = plans.iter().find(|plan| plan.provider.as_str() == provider);
            let own: Vec<&Grant> = own_grants(&grants, &provider).collect();
            let (position, credits) = position(span, now, &provider, &days, &own, plan);
            total.add(&position);
            let complimentary_today = plan
                .filter(|plan| plan.complimentary_flagship_daily_tokens > 0)
                .map(|plan| {
                    let today = now.date_naive();
                    let bill = days.billed.get(&today).copied().unwrap_or_default();
                    Complimentary {
                        flagship_tokens: bill.flagship_tokens,
                        flagship_limit: plan.complimentary_flagship_daily_tokens,
                        mini_tokens: bill.mini_tokens,
                        mini_limit: plan.complimentary_mini_daily_tokens,
                    }
                });
            providers.push(ProviderPosition {
                provider,
                position,
                plan: plan.cloned(),
                credits,
                complimentary_today,
            });
        }
        Ok(Summary {
            since: span.first,
            until: span.last,
            total,
            providers,
        })
    }

    /// Every day from the oldest grant on, because earlier days decide what credit is left.
    async fn days(
        &self,
        span: DaySpan,
        grants: &[Grant],
    ) -> Result<BTreeMap<String, Days>, GatewayError> {
        let oldest = grants
            .iter()
            .map(|grant| grant.granted_at.date_naive())
            .min();
        let from = oldest.map_or(span.first, |day| day.min(span.first));
        let recorded = sqlx::query_as(
            "SELECT CASE provider WHEN 'kimi' THEN 'moonshot' ELSE provider END, \
                    (created_at AT TIME ZONE 'UTC')::date, \
                    COALESCE(SUM(cost_usd) FILTER (WHERE billing_mode = 'api'), 0)::float8, \
                    COALESCE(SUM(COALESCE(gross_catalog_cost_usd, cost_usd)) \
                      FILTER (WHERE billing_mode = 'api'), 0)::float8, \
                    COALESCE(SUM(complimentary_discount_usd) \
                      FILTER (WHERE billing_mode = 'api'), 0)::float8, \
                    COALESCE(SUM(cost_usd) FILTER (WHERE billing_mode = 'subscription'), 0)::float8 \
             FROM counted_spend WHERE created_at >= $1 AND created_at < $2 GROUP BY 1, 2",
        )
        .bind(day_start(from))
        .bind(span.end());
        let recorded: Vec<RecordedRow> = report(&self.reports, "finance recorded", async |conn| {
            recorded.fetch_all(conn).await
        })
        .await?;
        let billed = sqlx::query_as(
            "SELECT provider, day, CASE WHEN BOOL_AND(cost_observed) THEN SUM(billed_usd)::float8 END, \
                    BOOL_AND(is_complete AND cost_observed), \
                    SUM(incentivized_savings_usd)::float8, \
                    SUM(incentivized_flagship_tokens)::bigint, SUM(incentivized_mini_tokens)::bigint, \
                    COALESCE(BOOL_AND(savings_estimated) FILTER (WHERE incentive_observed),FALSE) \
             FROM provider_billed_daily WHERE day >= $1 AND day <= $2 GROUP BY 1, 2",
        )
        .bind(from)
        .bind(span.last);
        let billed: Vec<BilledRow> = report(&self.reports, "finance billed", async |conn| {
            billed.fetch_all(conn).await
        })
        .await?;

        let mut days = BTreeMap::<String, Days>::new();
        for (provider, day, api_usd, gross_usd, discount_usd, subscription_usd) in recorded {
            let own = RecordedDay {
                api_usd,
                gross_usd,
                discount_usd,
                subscription_usd,
            };
            days.entry(provider).or_default().recorded.insert(day, own);
        }
        for (
            provider,
            day,
            billed_usd,
            is_complete,
            savings_usd,
            flagship_tokens,
            mini_tokens,
            savings_estimated,
        ) in billed
        {
            let bill = Bill {
                billed_usd,
                is_complete,
                savings_usd,
                flagship_tokens,
                mini_tokens,
                savings_estimated,
            };
            days.entry(provider).or_default().billed.insert(day, bill);
        }
        Ok(days)
    }
}

fn own_grants<'a>(grants: &'a [Grant], provider: &'a str) -> impl Iterator<Item = &'a Grant> {
    let is_own = move |grant: &&Grant| grant.provider.as_str() == provider;
    grants.iter().filter(is_own)
}

fn credit(grant: &Grant) -> Credit {
    Credit {
        purchased: grant.grant_type == GrantType::Prepaid,
        amount_usd: grant.amount_usd,
        granted_at: grant.granted_at,
        expires_at: grant.expires_at,
    }
}

fn position(
    span: DaySpan,
    now: DateTime<Utc>,
    provider: &str,
    days: &Days,
    grants: &[&Grant],
    plan: Option<&Plan>,
) -> (Position, Vec<CreditLeft>) {
    let mut position = Position::default();
    for (day, own) in days.recorded.iter().filter(|(day, _)| span.contains(**day)) {
        position.gross_catalog_usd += own.gross_usd;
        position.subscription_api_equiv_usd += own.subscription_usd;
        if !days
            .billed
            .get(day)
            .is_some_and(|bill| bill.is_complete || bill.savings_estimated)
        {
            position.complimentary_savings_usd += own.discount_usd;
        }
    }
    for (day, bill) in days.complete_bills().filter(|(day, _)| span.contains(*day)) {
        let own = days.recorded.get(&day).copied().unwrap_or_default();
        position.complimentary_savings_usd += bill.savings_usd;
        if let Some(cost) = bill.billed_usd {
            *position.reconciliation_delta_usd.get_or_insert(0.0) += cost - own.api_usd;
        }
    }
    for (_, bill) in days
        .billed
        .iter()
        .filter(|(day, bill)| span.contains(**day) && !bill.is_complete)
    {
        if let Some(cost) = bill.billed_usd {
            *position.provider_reported_usd.get_or_insert(0.0) += cost;
        }
        if bill.savings_estimated {
            position.complimentary_savings_usd += bill.savings_usd;
        }
    }

    let credits: Vec<Credit> = grants.iter().copied().map(credit).collect();
    let costs = days.costs(provider, now.date_naive());
    let allocation = allocate(&credits, &costs);
    for day in days.positions(span, provider, &costs, &allocation) {
        position.gateway_api_usd += day.gateway_api_usd;
        if let Some(billed) = day.provider_billed_usd {
            *position.provider_billed_usd.get_or_insert(0.0) += billed;
        }
        position.included_credit_applied_usd += day.included_credit_applied_usd;
        position.purchased_credit_applied_usd += day.purchased_credit_applied_usd;
        position.net_cash_api_usd += day.net_cash_api_usd;
    }
    let at = now.min(span.end() - chrono::Duration::microseconds(1));
    let mut left: Vec<CreditLeft> = grants
        .iter()
        .zip(&credits)
        .zip(&allocation.remaining)
        .filter(|((_, credit), remaining)| credit.is_live(at) && **remaining > 0.0)
        .map(|((grant, _), remaining)| CreditLeft {
            grant: (*grant).clone(),
            remaining_usd: *remaining,
        })
        .collect();
    left.sort_by_key(|credit| credit.grant.expires_at.unwrap_or(DateTime::<Utc>::MAX_UTC));
    for credit in &left {
        if credit.grant.grant_type == GrantType::Prepaid {
            position.purchased_credit_remaining_usd += credit.remaining_usd;
        } else {
            position.included_credit_remaining_usd += credit.remaining_usd;
        }
    }
    position.included_credit_available_usd =
        position.included_credit_applied_usd + position.included_credit_remaining_usd;

    if let Some(plan) = plan {
        position.subscription_fee_usd = plan.monthly_fee_usd * span.days() / DAYS_PER_MONTH;
    }
    position.set_roi();
    (position, left)
}
