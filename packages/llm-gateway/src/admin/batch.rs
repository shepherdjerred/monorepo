use super::AdminState;
use crate::anthropic_batch::proxy::BatchRecoveryRequest;
use crate::auth;
use crate::reverse_proxy::error_response;
use crate::types::GatewayError;
use axum::Json;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use std::sync::Arc;
use uuid::Uuid;

/// Check a token that grants one internal route rather than the admin API.
pub(super) fn verify_service_token(
    headers: &HeaderMap,
    expected: Option<&str>,
    purpose: &str,
) -> Result<(), GatewayError> {
    let authorized = expected
        .filter(|token| !token.trim().is_empty())
        .zip(auth::extract_bearer_token(headers))
        .is_some_and(|(token, provided)| auth::constant_time_eq(token.trim(), &provided));
    if authorized {
        Ok(())
    } else {
        Err(GatewayError::Unauthorized(format!(
            "invalid {purpose} bearer token"
        )))
    }
}

pub(super) async fn reconcile_anthropic_batches_scoped(
    State(state): State<Arc<AdminState>>,
    headers: HeaderMap,
) -> Response {
    let token = state.config.batch_reconcile_token.as_deref();
    if let Err(err) = verify_service_token(&headers, token, "Anthropic batch reconciliation") {
        return error_response(&err);
    }
    reconcile_anthropic_batches(State(state)).await
}

pub(super) async fn reconcile_anthropic_batches(State(state): State<Arc<AdminState>>) -> Response {
    let Some(proxy) = &state.batches else {
        return unavailable();
    };
    match proxy.reconcile_due().await {
        Ok(report) => {
            let status = if report.started == 0 {
                StatusCode::OK
            } else {
                StatusCode::ACCEPTED
            };
            (status, Json(report)).into_response()
        }
        Err(error) => error_response(&error),
    }
}

pub(super) async fn list_unresolved_batches(State(state): State<Arc<AdminState>>) -> Response {
    let Some(proxy) = &state.batches else {
        return unavailable();
    };
    match proxy.list_unresolved().await {
        Ok(batches) => Json(batches).into_response(),
        Err(error) => error_response(&error),
    }
}

pub(super) async fn recover_unresolved_batch(
    State(state): State<Arc<AdminState>>,
    Path(id): Path<Uuid>,
    Json(request): Json<BatchRecoveryRequest>,
) -> Response {
    let Some(proxy) = &state.batches else {
        return unavailable();
    };
    match proxy.recover(id, request).await {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(error) => error_response(&error),
    }
}

fn unavailable() -> Response {
    error_response(&GatewayError::Config(
        "Anthropic batch storage is not available".to_owned(),
    ))
}
