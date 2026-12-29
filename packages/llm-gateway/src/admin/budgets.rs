use super::{AdminState, BudgetQueryParams, UpsertBudgetRequest, deleted};
use crate::policy::{budget_period_start, monthly_cycle_at, period_start_utc};
use crate::reverse_proxy::error_response;
use crate::types::admin::{BudgetOwner, BudgetStanding, period_end_utc};
use crate::types::limits::{SharedBudget, SharedBudgetEnforcement};
use crate::types::{BudgetPeriod, BudgetPolicy, GatewayError, Provider};
use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use uuid::Uuid;

/// A cap on API spend by every key together, for one provider or, without `provider`, for all.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct UpsertSharedBudgetRequest {
    provider: Option<Provider>,
    period: BudgetPeriod,
    soft_limit_usd: Option<f64>,
    hard_limit_usd: f64,
    #[serde(default)]
    enforcement: SharedBudgetEnforcement,
}

/// A budget and where it stands in its current period.
#[derive(Debug, Serialize)]
struct WithStanding<T> {
    #[serde(flatten)]
    budget: T,
    #[serde(flatten)]
    standing: BudgetStanding,
}

async fn standing(
    state: &AdminState,
    owner: BudgetOwner,
    period: BudgetPeriod,
    limits: (Option<f64>, f64),
) -> Result<BudgetStanding, GatewayError> {
    let since = period_start_utc(period, Utc::now());
    let spend = state.ledger.budget_spend(owner, since).await?;
    let resets_at = period_end_utc(period, since);
    Ok(BudgetStanding::new(spend, limits, resets_at))
}

async fn key_budgets(
    state: &AdminState,
    key_id: Option<Uuid>,
) -> Result<Vec<WithStanding<BudgetPolicy>>, GatewayError> {
    let mut budgets = Vec::new();
    for budget in state.store.list_budgets(key_id).await? {
        let owner = BudgetOwner::VirtualKey(budget.virtual_key_id);
        let limits = (budget.soft_limit_usd, budget.hard_limit_usd);
        let standing = standing(state, owner, budget.period, limits).await?;
        budgets.push(WithStanding { budget, standing });
    }
    Ok(budgets)
}

async fn shared_budgets(
    state: &AdminState,
) -> Result<Vec<WithStanding<SharedBudget>>, GatewayError> {
    let mut budgets = Vec::new();
    for budget in state.store.list_shared_budgets().await? {
        let owner = budget
            .provider
            .map_or(BudgetOwner::AllProviders, BudgetOwner::Provider);
        let limits = (budget.soft_limit_usd, budget.hard_limit_usd);
        let since = budget_period_start(
            budget.period,
            Utc::now(),
            budget.enforcement.billing_cycle_day,
        );
        let mut spend = state.ledger.budget_spend(owner, since).await?;
        if let (Some(provider), Some(account)) = (
            budget.provider,
            budget.enforcement.billing_account_id.as_deref(),
        ) {
            spend.spent_usd = (state
                .store
                .provider_budget_debit_since(provider, account, since)
                .await?
                - spend.reserved_usd)
                .max(0.0);
            spend.estimated_usd = 0.0;
        }
        let resets_at = budget.enforcement.billing_cycle_day.map_or_else(
            || period_end_utc(budget.period, since),
            |day| {
                monthly_cycle_at(
                    period_start_utc(BudgetPeriod::Monthly, since) + chrono::Months::new(1),
                    day,
                )
            },
        );
        let standing = BudgetStanding::new(spend, limits, resets_at);
        budgets.push(WithStanding { budget, standing });
    }
    Ok(budgets)
}

pub(super) async fn delete_budget(
    State(state): State<Arc<AdminState>>,
    Path(id): Path<Uuid>,
) -> Response {
    deleted(id, state.ledger.delete_budget(id).await)
}

pub(super) async fn delete_shared_budget(
    State(state): State<Arc<AdminState>>,
    Path(id): Path<Uuid>,
) -> Response {
    deleted(id, state.ledger.delete_shared_budget(id).await)
}

pub(super) async fn list_budgets(
    State(state): State<Arc<AdminState>>,
    Query(query): Query<BudgetQueryParams>,
) -> Response {
    match key_budgets(&state, query.key_id).await {
        Ok(budgets) => (StatusCode::OK, Json(budgets)).into_response(),
        Err(err) => error_response(&err),
    }
}

pub(super) async fn upsert_budget(
    State(state): State<Arc<AdminState>>,
    Json(req): Json<UpsertBudgetRequest>,
) -> Response {
    if let Err(err) = check_budget_amounts(req.soft_limit_usd, req.hard_limit_usd) {
        return error_response(&err);
    }

    match state
        .store
        .upsert_budget(
            req.virtual_key_id,
            req.period,
            req.soft_limit_usd,
            req.hard_limit_usd,
        )
        .await
    {
        Ok(budget) => (StatusCode::OK, Json(budget)).into_response(),
        Err(err) => error_response(&err),
    }
}

fn check_budget_amounts(soft: Option<f64>, hard: f64) -> Result<(), GatewayError> {
    for (name, limit) in [("hard_limit_usd", Some(hard)), ("soft_limit_usd", soft)] {
        if limit.is_some_and(|usd| !usd.is_finite() || usd < 0.0) {
            return Err(GatewayError::BadRequest(format!(
                "{name} must be finite and >= 0"
            )));
        }
    }
    Ok(())
}

pub(super) async fn list_shared_budgets(State(state): State<Arc<AdminState>>) -> Response {
    match shared_budgets(&state).await {
        Ok(budgets) => (StatusCode::OK, Json(budgets)).into_response(),
        Err(err) => error_response(&err),
    }
}

pub(super) async fn upsert_shared_budget(
    State(state): State<Arc<AdminState>>,
    Json(req): Json<UpsertSharedBudgetRequest>,
) -> Response {
    if let Err(err) = check_budget_amounts(req.soft_limit_usd, req.hard_limit_usd) {
        return error_response(&err);
    }
    let valid_billing = match (
        req.enforcement.billing_cycle_day,
        req.enforcement.billing_account_id.as_deref(),
    ) {
        (None, None) => true,
        (Some(day), Some(account)) => {
            (1..=31).contains(&day)
                && !account.trim().is_empty()
                && req.provider.is_some()
                && req.period == BudgetPeriod::Monthly
                && !req.enforcement.warning_only
        }
        _ => false,
    };
    if !valid_billing || (req.enforcement.warning_only && req.soft_limit_usd.is_none()) {
        return error_response(&GatewayError::BadRequest("Billing scope requires a provider, monthly period, cycle day and account; warning-only policies require a warning threshold".to_owned()));
    }
    match state
        .store
        .upsert_shared_budget_with_enforcement(
            req.provider,
            req.period,
            req.soft_limit_usd,
            req.hard_limit_usd,
            req.enforcement,
        )
        .await
    {
        Ok(budget) => (StatusCode::OK, Json(budget)).into_response(),
        Err(err) => error_response(&err),
    }
}
