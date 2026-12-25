use super::error_response;
use crate::types::limits::SoftLimit;
use crate::types::{GatewayError, PolicyRejection, Provider, RejectionReason, TelemetrySink};
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use serde_json::json;

pub(super) const BUDGET_WARNING_HEADER: HeaderName =
    HeaderName::from_static("x-llm-budget-warning");

/// Counts policy outcomes for one request.
pub(super) struct RejectionRecorder<'a> {
    pub(super) telemetry: &'a dyn TelemetrySink,
    pub(super) caller: &'a str,
    pub(super) provider: Provider,
}

impl RejectionRecorder<'_> {
    pub(super) async fn refuse(&self, rejection: PolicyRejection) -> Response {
        if let Some(reason) = rejection.reason {
            self.telemetry
                .record_budget_rejected(self.caller, self.provider, reason)
                .await;
        }
        error_response(&rejection.error)
    }

    /// Answers a body that was not parsed. Clients act on a request that is too large, so that
    /// one has the shape their API gives it.
    pub(super) async fn refuse_body(&self, error: &GatewayError) -> Response {
        let GatewayError::TooLarge(_) = error else {
            return error_response(error);
        };
        let reason = RejectionReason::RequestTooLarge;
        tracing::warn!(
            caller = self.caller,
            %error,
            "refused a request that is too large"
        );
        self.telemetry
            .record_budget_rejected(self.caller, self.provider, reason)
            .await;
        let (code, message) = (reason.as_str(), error.to_string());
        let body = if self.provider == Provider::Anthropic {
            json!({"type": "error", "error": {"type": code, "message": message}})
        } else {
            json!({"error": {
                "message": message, "type": "invalid_request_error", "param": null, "code": code
            }})
        };
        (StatusCode::PAYLOAD_TOO_LARGE, axum::Json(body)).into_response()
    }

    pub(super) fn note_soft_limits(&self, exceeded: &[SoftLimit]) {
        for limit in exceeded {
            self.telemetry
                .record_soft_limit_exceeded(self.caller, self.provider, *limit);
        }
    }
}

/// `scope:period` for each soft limit the request went over.
pub(super) fn add_budget_warning(headers: &mut HeaderMap, exceeded: &[SoftLimit]) {
    if exceeded.is_empty() {
        return;
    }
    let limits: Vec<String> = exceeded
        .iter()
        .map(|limit| format!("{}:{}", limit.scope.as_str(), limit.period.as_str()))
        .collect();
    if let Ok(warning) = HeaderValue::from_str(&limits.join(", ")) {
        headers.insert(BUDGET_WARNING_HEADER, warning);
    }
}
