use super::{AdminState, BudgetQueryParams, UpsertBudgetRequest};
use crate::reverse_proxy::error_response;
use crate::types::{BudgetPeriod, GatewayError, Provider};
use axum::Json;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use std::sync::Arc;

/// A cap on API spend by every key together, for one provider or, without `provider`, for all.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct UpsertSharedBudgetRequest {
    provider: Option<Provider>,
    period: BudgetPeriod,
    soft_limit_usd: Option<f64>,
    hard_limit_usd: f64,
}

pub(super) async fn list_budgets(
    State(state): State<Arc<AdminState>>,
    Query(query): Query<BudgetQueryParams>,
) -> Response {
    match state.store.list_budgets(query.key_id).await {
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
    match state.store.list_shared_budgets().await {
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
    match state
        .store
        .upsert_shared_budget(
            req.provider,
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
