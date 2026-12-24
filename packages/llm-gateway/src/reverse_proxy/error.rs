use crate::types::GatewayError;
use axum::http::header::RETRY_AFTER;
use axum::http::{HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use serde_json::json;

/// Convert a [`GatewayError`] into a structured JSON HTTP [`Response`].
pub fn error_response(err: &GatewayError) -> Response {
    let (status, code) = match err {
        GatewayError::Unauthorized(_) => (StatusCode::UNAUTHORIZED, "unauthorized"),
        GatewayError::Forbidden(_) => (StatusCode::FORBIDDEN, "forbidden"),
        GatewayError::KillSwitched(_) => (StatusCode::FORBIDDEN, "kill_switched"),
        GatewayError::BudgetExceeded(_) => (StatusCode::TOO_MANY_REQUESTS, "budget_exceeded"),
        GatewayError::RateLimited(_) => (StatusCode::TOO_MANY_REQUESTS, "rate_limited"),
        GatewayError::BadRequest(_) => (StatusCode::BAD_REQUEST, "bad_request"),
        GatewayError::TooLarge(_) => (StatusCode::PAYLOAD_TOO_LARGE, "request_too_large"),
        GatewayError::NotFound(_) => (StatusCode::NOT_FOUND, "not_found"),
        GatewayError::Busy(_) => (StatusCode::SERVICE_UNAVAILABLE, "busy"),
        GatewayError::TimedOut(_) => (StatusCode::GATEWAY_TIMEOUT, "timed_out"),
        GatewayError::Upstream(_) => (StatusCode::BAD_GATEWAY, "upstream_error"),
        GatewayError::Config(_)
        | GatewayError::Storage(_)
        | GatewayError::Tls(_)
        | GatewayError::Internal(_) => (StatusCode::INTERNAL_SERVER_ERROR, "internal_error"),
    };

    let body = json!({
        "error": {
            "code": code,
            "message": err.to_string(),
        }
    });

    let mut response = (status, axum::Json(body)).into_response();
    if matches!(err, GatewayError::Busy(_)) {
        let seconds = HeaderValue::from_static("5");
        response.headers_mut().insert(RETRY_AFTER, seconds);
    }
    response
}
