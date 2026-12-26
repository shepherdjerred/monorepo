use super::error_response;
use crate::types::limits::SoftLimit;
use crate::types::{PolicyRejection, Provider, TelemetrySink};
use axum::http::{HeaderMap, HeaderName, HeaderValue};
use axum::response::Response;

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
