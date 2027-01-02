use super::batch::verify_service_token;
use super::reports::respond;
use super::{AdminState, deleted};
use crate::finance::backfill::BackfillRequest;
use crate::finance::balances::NewBalanceSnapshot;
use crate::finance::billing_mode::BillingModeRequest;
use crate::finance::duplicates::DuplicatesRequest;
use crate::finance::{BillingReport, DaySpan, Finance, NewGrant, PlanPatch};
use crate::reverse_proxy::error_response;
use crate::types::{GatewayError, Provider};
use axum::Json;
use axum::extract::{Path, Query, Request, State};
use axum::middleware::Next;
use axum::response::Response;
use chrono::{DateTime, Datelike, NaiveDate, Utc};
use serde::Deserialize;
use serde_json::json;
use std::sync::Arc;
use uuid::Uuid;

/// Whole UTC days, both included. The default is the month to date.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct SummaryParams {
    since: Option<NaiveDate>,
    until: Option<NaiveDate>,
}

impl SummaryParams {
    fn span(self, now: DateTime<Utc>) -> Result<DaySpan, GatewayError> {
        let until = self.until.unwrap_or_else(|| now.date_naive());
        let month_start = until.with_day(1).unwrap_or(until);
        DaySpan::new(self.since.unwrap_or(month_start), until)
    }
}

impl AdminState {
    fn finance(&self) -> Result<&Finance, GatewayError> {
        self.finance
            .as_ref()
            .ok_or_else(|| GatewayError::Config("finances need PostgreSQL".to_owned()))
    }
}

pub(super) async fn summary(
    State(state): State<Arc<AdminState>>,
    Query(params): Query<SummaryParams>,
) -> Response {
    let now = Utc::now();
    let report = async { state.finance()?.summary(params.span(now)?, now).await };
    respond(report.await)
}

pub(super) async fn daily(
    State(state): State<Arc<AdminState>>,
    Query(params): Query<SummaryParams>,
) -> Response {
    let now = Utc::now();
    let report = async { state.finance()?.daily(params.span(now)?, now).await };
    respond(report.await)
}

pub(super) async fn plans(State(state): State<Arc<AdminState>>) -> Response {
    respond(async { state.finance()?.plans().await }.await)
}

pub(super) async fn update_plan(
    State(state): State<Arc<AdminState>>,
    Path(provider): Path<String>,
    Json(patch): Json<PlanPatch>,
) -> Response {
    let update = async {
        let provider = Provider::parse(&provider)?;
        state.finance()?.update_plan(provider, patch).await
    };
    respond(update.await)
}

pub(super) async fn grants(State(state): State<Arc<AdminState>>) -> Response {
    respond(async { state.finance()?.grants().await }.await)
}

pub(super) async fn runway(State(state): State<Arc<AdminState>>) -> Response {
    respond(async { state.finance()?.runway(Utc::now()).await }.await)
}

pub(super) async fn balance_snapshots(State(state): State<Arc<AdminState>>) -> Response {
    respond(async { state.finance()?.latest_balance_snapshots().await }.await)
}

pub(super) async fn add_balance_snapshot(
    State(state): State<Arc<AdminState>>,
    Json(snapshot): Json<NewBalanceSnapshot>,
) -> Response {
    let outcome = async {
        state
            .finance()?
            .record_balance_snapshot(snapshot, Utc::now())
            .await
    };
    respond(outcome.await)
}

pub(super) async fn add_grant(
    State(state): State<Arc<AdminState>>,
    Json(grant): Json<NewGrant>,
) -> Response {
    respond(async { state.finance()?.add_grant(grant).await }.await)
}

pub(super) async fn delete_grant(
    State(state): State<Arc<AdminState>>,
    Path(id): Path<Uuid>,
) -> Response {
    let outcome = async { state.finance()?.delete_grant(id).await };
    deleted(id, outcome.await)
}

/// Accepts only the billing worker's token, before the body is read.
pub(super) async fn require_billing_token(
    State(state): State<Arc<AdminState>>,
    request: Request,
    next: Next,
) -> Response {
    let token = state.config.billing_ingest_token.as_deref();
    match verify_service_token(request.headers(), token, "billing ingest") {
        Ok(()) => next.run(request).await,
        Err(err) => error_response(&err),
    }
}

/// Accepts the batch reconciliation token, which the Temporal worker already holds.
pub(super) async fn require_batch_token(
    State(state): State<Arc<AdminState>>,
    request: Request,
    next: Next,
) -> Response {
    let token = state.config.batch_reconcile_token.as_deref();
    match verify_service_token(request.headers(), token, "batch reconciliation") {
        Ok(()) => next.run(request).await,
        Err(err) => error_response(&err),
    }
}

pub(super) async fn ingest_bills(
    State(state): State<Arc<AdminState>>,
    Json(report): Json<BillingReport>,
) -> Response {
    let ingest = async {
        let finance = state.finance()?;
        let written = finance.record_billing(&report).await?;
        let signals = finance
            .runway(Utc::now())
            .await?
            .into_iter()
            .map(|row| row.signal())
            .collect::<Vec<_>>();
        Ok(json!({ "written": written, "signals": signals }))
    };
    respond(ingest.await)
}

pub(super) async fn backfill(
    State(state): State<Arc<AdminState>>,
    Json(request): Json<BackfillRequest>,
) -> Response {
    let run = async { state.finance()?.backfill_prices(&request, Utc::now()).await };
    respond(run.await)
}

pub(super) async fn duplicates(
    State(state): State<Arc<AdminState>>,
    Json(request): Json<DuplicatesRequest>,
) -> Response {
    respond(async { state.finance()?.change_duplicates(&request).await }.await)
}

pub(super) async fn billing_mode(
    State(state): State<Arc<AdminState>>,
    Json(request): Json<BillingModeRequest>,
) -> Response {
    respond(async { state.finance()?.change_billing_mode(&request).await }.await)
}
