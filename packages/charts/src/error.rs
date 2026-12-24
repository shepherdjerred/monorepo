use axum::Json;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::Serialize;
use thiserror::Error;

use crate::quota::QuotaUsage;

#[derive(Debug, Error)]
pub enum AppError {
    #[error("configuration error: {0}")]
    Config(String),

    #[error("{0}")]
    BadRequest(String),

    #[error("unauthorized")]
    Unauthorized,

    #[error("{0}")]
    NotFound(String),

    #[error("{0}")]
    Conflict(String),

    #[error("{0}")]
    PayloadTooLarge(String),

    #[error("{0}")]
    QuotaExceeded(QuotaUsage),

    #[error("service unavailable: {0}")]
    Unavailable(String),

    #[error("storage error: {0}")]
    Storage(String),

    #[error("internal error: {0}")]
    Internal(String),
}

#[derive(Serialize)]
struct ErrorBody {
    error: String,
    #[serde(flatten, skip_serializing_if = "Option::is_none")]
    quota: Option<QuotaErrorBody>,
}

/// The machine-readable half of a quota rejection.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct QuotaErrorBody {
    code: &'static str,
    upload_bytes: u64,
    used_bytes: u64,
    quota_bytes: u64,
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let status = match &self {
            Self::Config(_) | Self::Storage(_) | Self::Internal(_) => {
                StatusCode::INTERNAL_SERVER_ERROR
            }
            Self::BadRequest(_) => StatusCode::BAD_REQUEST,
            Self::Unauthorized => StatusCode::UNAUTHORIZED,
            Self::NotFound(_) => StatusCode::NOT_FOUND,
            Self::Conflict(_) => StatusCode::CONFLICT,
            Self::PayloadTooLarge(_) => StatusCode::PAYLOAD_TOO_LARGE,
            Self::QuotaExceeded(_) => StatusCode::INSUFFICIENT_STORAGE,
            Self::Unavailable(_) => StatusCode::SERVICE_UNAVAILABLE,
        };

        if matches!(status, StatusCode::INTERNAL_SERVER_ERROR) {
            tracing::error!(error = %self, "request failed with internal error");
        }

        let message = match &self {
            Self::Config(_) | Self::Storage(_) | Self::Internal(_) => {
                "internal server error".to_owned()
            }
            other => other.to_string(),
        };

        let quota = match &self {
            Self::QuotaExceeded(usage) => Some(QuotaErrorBody {
                code: "quota_exceeded",
                upload_bytes: usage.upload_bytes,
                used_bytes: usage.used_bytes,
                quota_bytes: usage.quota_bytes,
            }),
            _ => None,
        };

        let mut response = (
            status,
            Json(ErrorBody {
                error: message,
                quota,
            }),
        )
            .into_response();
        if matches!(self, Self::Unauthorized) {
            response.headers_mut().insert(
                header::WWW_AUTHENTICATE,
                HeaderValue::from_static("Basic realm=\"charts\""),
            );
        }
        response
    }
}
