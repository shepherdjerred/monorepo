use super::AdminState;
use crate::reverse_proxy::error_response;
use crate::types::GatewayError;
use crate::types::admin::AuditQuery;
use axum::Json;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use std::sync::Arc;

const ACTOR_HEADER: &str = "x-llm-admin-actor";

/// Who the caller says they are. The admin token is shared, so this is a claim, not an identity.
pub(super) fn actor(headers: &HeaderMap) -> Result<String, GatewayError> {
    let Some(value) = headers.get(ACTOR_HEADER) else {
        return Ok("admin".to_owned());
    };
    value
        .to_str()
        .ok()
        .map(str::trim)
        .filter(|actor| !actor.is_empty() && actor.len() <= 200)
        .map(str::to_owned)
        .ok_or_else(|| {
            GatewayError::BadRequest(format!(
                "{ACTOR_HEADER} must be 1 to 200 printable ASCII characters"
            ))
        })
}

pub(super) async fn list_audit_log(
    State(state): State<Arc<AdminState>>,
    Query(query): Query<AuditQuery>,
) -> Response {
    match state.ledger.audit_log(query).await {
        Ok(entries) => (StatusCode::OK, Json(entries)).into_response(),
        Err(err) => error_response(&err),
    }
}
