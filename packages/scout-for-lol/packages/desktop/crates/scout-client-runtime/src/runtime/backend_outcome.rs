//! One place that records what a Scout backend call returned.

use scout_client_core::backend::BackendError;
use scout_client_core::diagnostics::DiagnosticCategory;
use scout_client_core::diagnostics::DiagnosticEvent;
use scout_client_core::diagnostics::DiagnosticLevel;
use scout_client_core::diagnostics::DiagnosticOutcome;
use scout_client_core::diagnostics::Diagnostics;

/// Record one Scout backend call and hand back its result as a message.
///
/// The client used to stringify a `BackendError` at the first call boundary,
/// which threw away the status before anything could count or branch on it.
/// Every caller now goes through here, so the counters and the log agree about
/// what the server said.
pub(super) fn record_backend_outcome<T>(
    diagnostics: &Diagnostics,
    operation: &'static str,
    started: std::time::Instant,
    outcome: Result<T, BackendError>,
    bytes: Option<u64>,
    escalate_transient: bool,
) -> Result<T, String> {
    let elapsed = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
    let status = outcome.as_ref().err().and_then(BackendError::status);
    diagnostics
        .counters()
        .http_response(outcome.as_ref().map_or(status, |_| Some(200)));
    let (level, result) = match &outcome {
        Ok(_) => (DiagnosticLevel::Info, DiagnosticOutcome::Succeeded),
        // The server asked for this retry, or refused an old build the user
        // must upgrade; below Error, so no sink reports either. The outbox
        // keeps the batch through both.
        Err(error) if error.is_designed_retry() || error.upgrade_required().is_some() => {
            (DiagnosticLevel::Warn, DiagnosticOutcome::Deferred)
        }
        // Transient transport, rate-limit, and gateway errors stay local
        // warnings unless a sustained server outage has escalated once.
        // Client-side transport and rate-limit failures never escalate.
        Err(error)
            if error.is_transient()
                && (!escalate_transient || !error.is_transient_server_error()) =>
        {
            (DiagnosticLevel::Warn, DiagnosticOutcome::Deferred)
        }
        Err(_) => (DiagnosticLevel::Error, DiagnosticOutcome::Failed),
    };
    let mut event = DiagnosticEvent::new(level, DiagnosticCategory::Backend, operation, result)
        .with_duration_ms(elapsed);
    if let Some(status) = status {
        event = event.with_status(status);
    }
    if let Some(bytes) = bytes {
        event = event.with_bytes(bytes);
    }
    if let Err(error) = &outcome {
        event = event.with_detail(
            error
                .server_message()
                .map_or_else(|| error.to_string(), str::to_owned),
        );
    }
    diagnostics.record(event);
    outcome.map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use scout_client_core::backend::ScoutBackendClient;
    use scout_client_core::credentials::DeviceCredential;
    use uuid::Uuid;

    use super::*;

    #[test]
    fn a_pending_binding_retry_is_recorded_below_error_and_still_fails_the_call() {
        let diagnostics = Diagnostics::in_memory();
        let pending = BackendError::Rejected {
            status: 503,
            message:
                r#"{"error":"binding_reconciliation_pending","message":"retry reconciliation"}"#
                    .to_owned(),
        };
        let unavailable = BackendError::Rejected {
            status: 503,
            message: "Service Unavailable".to_owned(),
        };
        // Designed retries stay Warn/Deferred even when escalation is requested,
        // while a non-designed 503 escalates to Error/Failed only when asked.
        assert!(
            record_backend_outcome::<()>(
                &diagnostics,
                "upload_observations",
                std::time::Instant::now(),
                Err(pending),
                None,
                true,
            )
            .is_err()
        );
        assert!(
            record_backend_outcome::<()>(
                &diagnostics,
                "upload_observations",
                std::time::Instant::now(),
                Err(unavailable),
                None,
                true,
            )
            .is_err()
        );
        let recorded: Vec<_> = diagnostics
            .events()
            .into_iter()
            .map(|event| (event.level, event.outcome, event.status))
            .collect();
        assert_eq!(
            recorded,
            [
                (
                    DiagnosticLevel::Warn,
                    DiagnosticOutcome::Deferred,
                    Some(503)
                ),
                (DiagnosticLevel::Error, DiagnosticOutcome::Failed, Some(503)),
            ]
        );
    }

    #[tokio::test]
    async fn record_backend_outcome_classifies_transient_vs_non_transient_failures()
    -> Result<(), Box<dyn std::error::Error>> {
        let diagnostics = Diagnostics::in_memory();

        // Produce a real transport BackendError::Request against a closed loopback port.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let closed_origin = format!("http://{}", listener.local_addr()?);
        drop(listener);
        let backend = ScoutBackendClient::new(&closed_origin)?;
        let credential = DeviceCredential {
            device_id: Uuid::new_v4(),
            token: "token".to_owned(),
        };
        let Err(transport_error) = backend.check_in(&credential, "0.1.0").await else {
            return Err("expected transport error against closed loopback port".into());
        };
        let Err(escalated_transport_error) = backend.check_in(&credential, "0.1.0").await else {
            return Err("expected second transport error against closed loopback port".into());
        };

        let cases = [
            (
                BackendError::Rejected {
                    status: 502,
                    message: "error code: 502".to_owned(),
                },
                false,
            ),
            (transport_error, false),
            (escalated_transport_error, true),
            (
                BackendError::Rejected {
                    status: 500,
                    message: "Internal Server Error".to_owned(),
                },
                false,
            ),
            (
                BackendError::Rejected {
                    status: 401,
                    message: "Unauthorized".to_owned(),
                },
                false,
            ),
        ];

        for (error, escalate) in cases {
            assert!(
                record_backend_outcome::<()>(
                    &diagnostics,
                    "upload_observations",
                    std::time::Instant::now(),
                    Err(error),
                    None,
                    escalate,
                )
                .is_err()
            );
        }

        let recorded: Vec<_> = diagnostics
            .events()
            .into_iter()
            .map(|event| (event.level, event.outcome, event.status))
            .collect();
        assert_eq!(
            recorded,
            [
                (
                    DiagnosticLevel::Warn,
                    DiagnosticOutcome::Deferred,
                    Some(502)
                ),
                (DiagnosticLevel::Warn, DiagnosticOutcome::Deferred, None),
                (DiagnosticLevel::Warn, DiagnosticOutcome::Deferred, None),
                (DiagnosticLevel::Error, DiagnosticOutcome::Failed, Some(500)),
                (DiagnosticLevel::Error, DiagnosticOutcome::Failed, Some(401)),
            ]
        );
        let readings: HashMap<&'static str, u64> =
            diagnostics.counters().readings().into_iter().collect();
        assert_eq!(readings.get("http_5xx"), Some(&2));
        assert_eq!(readings.get("http_4xx"), Some(&1));
        assert_eq!(readings.get("http_transport_errors"), Some(&2));
        Ok(())
    }

    #[test]
    fn an_upgrade_refusal_is_recorded_below_error_and_still_fails_the_call() {
        let diagnostics = Diagnostics::in_memory();
        let outcome: Result<(), BackendError> = Err(BackendError::UpgradeRequired(
            scout_client_core::protocol::ClientUpgradeRequired {
                error: scout_client_core::protocol::CLIENT_UPGRADE_REQUIRED_ERROR.to_owned(),
                minimum_version: "0.2.0".to_owned(),
            },
        ));
        let failure = record_backend_outcome(
            &diagnostics,
            "check_in",
            std::time::Instant::now(),
            outcome,
            None,
            false,
        );
        assert_eq!(
            failure,
            Err(
                "Scout needs Scout Client 0.2.0 or newer; update this app to keep reporting games"
                    .to_owned()
            )
        );
        let recorded: Vec<_> = diagnostics
            .events()
            .into_iter()
            .map(|event| (event.level, event.outcome, event.status))
            .collect();
        assert_eq!(
            recorded,
            [(
                DiagnosticLevel::Warn,
                DiagnosticOutcome::Deferred,
                Some(426)
            )]
        );
    }
}
