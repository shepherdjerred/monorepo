//! Read-only reports, and the fleet heartbeat that feeds one of them.

use super::AdminState;
use super::batch::verify_service_token;
use crate::admin_usage::{NEXT_CURSOR_HEADER, TraceQueryParams};
use crate::reports::fleet::Heartbeat;
use crate::reports::sessions::SessionCursor;
use crate::reports::spend::GroupBy;
use crate::reports::{Reports, Window};
use crate::reverse_proxy::error_response;
use crate::types::{GatewayError, TurnFilter};
use axum::Json;
use axum::extract::{Path, Query, Request, State};
use axum::http::StatusCode;
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use std::sync::Arc;

/// Room for the longest heartbeat that `Heartbeat::check` accepts.
pub(super) const HEARTBEAT_BODY_LIMIT_BYTES: usize = 16 * 1024;

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct ReportParams {
    /// Inclusive.
    pub(crate) since: Option<DateTime<Utc>>,
    /// Exclusive; defaults to now.
    pub(crate) until: Option<DateTime<Utc>>,
    limit: Option<i64>,
    pub(crate) group_by: Option<GroupBy>,
    /// The `x-next-cursor` header of the previous page of sessions.
    cursor: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub(super) struct PageParams {
    limit: Option<i64>,
    offset: Option<i64>,
}

impl ReportParams {
    fn window(&self, default: Duration) -> Result<Window, GatewayError> {
        let until = self.until.unwrap_or_else(Utc::now);
        let since = self.since.unwrap_or_else(|| until - default);
        if since >= until {
            return Err(GatewayError::BadRequest(
                "since must be earlier than until".to_owned(),
            ));
        }
        Ok(Window { since, until })
    }
}

impl AdminState {
    fn reports(&self) -> Result<&Reports, GatewayError> {
        self.reports
            .as_ref()
            .ok_or_else(|| GatewayError::Config("reports need PostgreSQL".to_owned()))
    }
}

pub(crate) fn respond<T: Serialize>(outcome: Result<T, GatewayError>) -> Response {
    match outcome {
        Ok(body) => (StatusCode::OK, Json(body)).into_response(),
        Err(err) => error_response(&err),
    }
}

pub(crate) async fn grouped_spend(
    state: &AdminState,
    params: ReportParams,
    pairs: &[(String, String)],
    group_by: GroupBy,
    daily: bool,
) -> Response {
    let report = async {
        let window = params.window(Duration::days(if daily { 30 } else { 1 }))?;
        let filter = TurnFilter::from_pairs(pairs)?;
        let reports = state.reports()?;
        reports
            .grouped_spend(window, group_by, &filter, daily)
            .await
    };
    respond(report.await)
}

pub(super) async fn sessions(
    State(state): State<Arc<AdminState>>,
    Query(params): Query<ReportParams>,
    Query(pairs): Query<Vec<(String, String)>>,
) -> Response {
    let report = async {
        let after = params.cursor.as_deref().map(SessionCursor::parse);
        let after = after.transpose()?;
        // Later pages keep the first page's window, so that new turns cannot reorder them.
        let window = match &after {
            Some(cursor) => cursor.window,
            None => params.window(Duration::days(1))?,
        };
        let limit = params.limit.unwrap_or(100).clamp(1, 500);
        let filter = TurnFilter::from_pairs(&pairs)?;
        let reports = state.reports()?;
        reports.sessions(window, &filter, limit, after).await
    };
    match report.await {
        Ok((rows, next)) => {
            let cursor = next.map(|next| [(NEXT_CURSOR_HEADER, next.encode())]);
            (StatusCode::OK, cursor, Json(rows)).into_response()
        }
        Err(err) => error_response(&err),
    }
}

pub(super) async fn session_turns(
    State(state): State<Arc<AdminState>>,
    Path(session_key): Path<String>,
    Query(page): Query<PageParams>,
) -> Response {
    let limit = page.limit.unwrap_or(500).clamp(1, 2000);
    let offset = page.offset.unwrap_or(0).max(0);
    let report = async {
        let reports = state.reports()?;
        let turns = reports.session_turns(&session_key, limit, offset).await?;
        if turns.is_empty() && offset == 0 {
            return Err(GatewayError::NotFound(format!(
                "session '{session_key}' has no turns"
            )));
        }
        Ok(turns)
    };
    respond(report.await)
}

/// On a trace that has more spans than the answer.
const TRUNCATED_HEADER: &str = "x-truncated";

pub(super) async fn trace(
    State(state): State<Arc<AdminState>>,
    Path(trace_id): Path<String>,
) -> Response {
    let report = async {
        let (spans, is_cut) =
            crate::db::traces::trace_spans(state.reports()?.requests(), &trace_id).await?;
        if spans.is_empty() {
            return Err(GatewayError::NotFound(format!(
                "trace '{trace_id}' is not archived"
            )));
        }
        Ok((is_cut.then_some([(TRUNCATED_HEADER, "true")]), Json(spans)))
    };
    match report.await {
        Ok(spans) => spans.into_response(),
        Err(err) => error_response(&err),
    }
}

/// The start of a window of one day that ends at `until`, or now.
pub(super) fn day_before(until: Option<DateTime<Utc>>) -> DateTime<Utc> {
    until.unwrap_or_else(Utc::now) - Duration::days(1)
}

pub(super) async fn facets(
    State(state): State<Arc<AdminState>>,
    Query(params): Query<TraceQueryParams>,
    Query(pairs): Query<Vec<(String, String)>>,
) -> Response {
    let report = async {
        let mut query = params.into_query(&pairs)?;
        query.since.get_or_insert_with(|| day_before(query.until));
        state.reports()?.facets(&query).await
    };
    respond(report.await)
}

pub(super) async fn catalog(State(state): State<Arc<AdminState>>) -> Response {
    let report = async { state.reports()?.catalog(Utc::now()).await };
    respond(report.await)
}

pub(super) async fn check_budget_totals(State(state): State<Arc<AdminState>>) -> Response {
    let check = async { state.reports()?.check_budget_totals().await };
    respond(check.await)
}

/// Accepts only the token that workstations hold, before the body is read.
pub(super) async fn require_heartbeat_token(
    State(state): State<Arc<AdminState>>,
    request: Request,
    next: Next,
) -> Response {
    let token = state.config.fleet_heartbeat_token.as_deref();
    match verify_service_token(request.headers(), token, "fleet heartbeat") {
        Ok(()) => next.run(request).await,
        Err(err) => error_response(&err),
    }
}

pub(super) async fn heartbeat(
    State(state): State<Arc<AdminState>>,
    Json(beat): Json<Heartbeat>,
) -> Response {
    let recorded = async {
        beat.check()?;
        state.reports()?.record_heartbeat(beat).await
    };
    match recorded.await {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(err) => error_response(&err),
    }
}

pub(super) async fn fleet_parity(State(state): State<Arc<AdminState>>) -> Response {
    let since = Utc::now() - Duration::days(30);
    let report = async { state.reports()?.fleet(since).await };
    respond(report.await)
}
