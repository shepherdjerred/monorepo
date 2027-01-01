//! Budget period windows and hard/soft threshold evaluation.

use crate::types::limits::{BudgetScope, SharedBudget, SoftLimit};
use crate::types::{BudgetPeriod, GatewayError, GatewayStore, PolicyRejection};
use chrono::{DateTime, Datelike, Duration as ChronoDuration, Utc};

pub(super) struct BudgetCheck {
    pub(super) scope: BudgetScope,
    pub(super) period: BudgetPeriod,
    pub(super) soft_limit_usd: Option<f64>,
    pub(super) hard_limit_usd: f64,
    pub(super) spent_usd: f64,
}

impl BudgetCheck {
    pub(super) fn evaluate(&self, owner: &str) -> Result<Option<SoftLimit>, PolicyRejection> {
        let Self {
            scope,
            period,
            spent_usd,
            ..
        } = *self;
        if spent_usd >= self.hard_limit_usd {
            return Err(PolicyRejection::new(
                scope.rejection(period),
                GatewayError::BudgetExceeded(format!(
                    "{} budget hard limit (${:.4}) reached for {owner} (spent ${spent_usd:.4})",
                    period.as_str(),
                    self.hard_limit_usd,
                )),
            ));
        }
        let Some(soft) = self.soft_limit_usd.filter(|soft| spent_usd >= *soft) else {
            return Ok(None);
        };
        tracing::warn!(
            owner,
            period = period.as_str(),
            spent_usd,
            soft_limit_usd = soft,
            "soft budget threshold reached"
        );
        Ok(Some(SoftLimit { scope, period }))
    }
}

/// Compute `(enforcing_spent_usd, catalog_debit_usd)` for a shared budget in its current period.
pub(crate) async fn shared_budget_debit(
    store: &dyn GatewayStore,
    budget: &SharedBudget,
    now: DateTime<Utc>,
) -> Result<(f64, f64), GatewayError> {
    let since = budget_period_start(budget.period, now, budget.enforcement.billing_cycle_day);
    let catalog_debit = store.shared_debit_since(budget.provider, since).await?;
    let spent_usd = match (
        budget.provider,
        budget.enforcement.billing_account_id.as_deref(),
    ) {
        (Some(provider), Some(account)) => {
            store
                .provider_budget_debit_since(provider, account, since)
                .await?
        }
        _ => catalog_debit,
    };
    Ok((spent_usd, catalog_debit))
}

pub(crate) fn budget_period_start(
    period: BudgetPeriod,
    now: DateTime<Utc>,
    cycle_day: Option<i16>,
) -> DateTime<Utc> {
    let Some(cycle_day) = cycle_day else {
        return period_start_utc(period, now);
    };
    let this_month = period_start_utc(BudgetPeriod::Monthly, now);
    let this_cycle = monthly_cycle_at(this_month, cycle_day);
    if this_cycle <= now {
        this_cycle
    } else {
        monthly_cycle_at(this_month - chrono::Months::new(1), cycle_day)
    }
}

pub(crate) fn monthly_cycle_at(month_start: DateTime<Utc>, cycle_day: i16) -> DateTime<Utc> {
    let next_month = month_start + chrono::Months::new(1);
    let days = (next_month - month_start).num_days();
    month_start + ChronoDuration::days(i64::from(cycle_day).min(days) - 1)
}

pub(crate) fn period_start_utc(period: BudgetPeriod, now: DateTime<Utc>) -> DateTime<Utc> {
    let today_midnight = now
        .date_naive()
        .and_hms_opt(0, 0, 0)
        .map(|dt| DateTime::<Utc>::from_naive_utc_and_offset(dt, Utc));

    match period {
        BudgetPeriod::Daily => today_midnight.unwrap_or_else(|| now - ChronoDuration::days(1)),
        BudgetPeriod::Weekly => {
            let days_from_monday = i64::from(now.weekday().num_days_from_monday());
            today_midnight.map_or_else(
                || now - ChronoDuration::weeks(1),
                |dt| dt - ChronoDuration::days(days_from_monday),
            )
        }
        BudgetPeriod::Monthly => chrono::NaiveDate::from_ymd_opt(now.year(), now.month(), 1)
            .and_then(|d| d.and_hms_opt(0, 0, 0))
            .map_or_else(
                || now - ChronoDuration::days(30),
                |dt| DateTime::<Utc>::from_naive_utc_and_offset(dt, Utc),
            ),
    }
}
