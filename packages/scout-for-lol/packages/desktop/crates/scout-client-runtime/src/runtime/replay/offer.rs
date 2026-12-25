//! Asking the server whether it wants a replay, before any bytes are sent.

use scout_client_core::backend::BackendError;
use scout_client_core::backend::ReplayOffer;
use scout_client_core::backend::ReplayOfferDecision;
use scout_client_core::backend::ScoutBackendClient;
use scout_client_core::credentials::DeviceCredential;
use scout_client_core::diagnostics::DiagnosticLevel;
use scout_client_core::diagnostics::DiagnosticOutcome;
use scout_client_core::diagnostics::Diagnostics;
use scout_client_core::outbox::ObservationOutbox;

use super::event::{ReplayEvent, record_replay_event};
use super::{ReplayCandidate, ReplayClock};

/// Number of deferrals after which a replay is worth a warning.
pub(super) const REPLAY_DEFERRAL_ATTENTION_ATTEMPTS: i64 = 5;

/// What the offer settled, before any bytes are read.
pub(super) enum ReplayOfferOutcome {
    /// The server wants it; upload.
    Send,
    /// Nothing more to do for this file until a lapsed rejection is re-checked.
    Settled,
    /// Ask again on a later scan.
    Deferred,
    /// The offer itself failed; record it and move to the next file.
    Unresolved(String),
}

/// Ask before sending, and record what the server said.
pub(super) async fn offer_replay(
    backend: &ScoutBackendClient,
    outbox: &ObservationOutbox,
    credential: &DeviceCredential,
    diagnostics: &Diagnostics,
    candidate: &ReplayCandidate<'_>,
    clock: &ReplayClock<'_>,
) -> Result<ReplayOfferOutcome, String> {
    let started = std::time::Instant::now();
    let outcome = backend
        .offer_replay(
            credential,
            candidate.game_id,
            &ReplayOffer {
                digest: candidate.digest,
                bytes: candidate.bytes,
                platform_id: candidate.platform_id,
            },
        )
        .await;
    let duration_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
    let status = outcome.as_ref().err().and_then(BackendError::status);
    diagnostics.counters().http_response(status);

    let decision = match outcome {
        Ok(decision) => decision,
        // A backend that predates the offer route has no opinion to give, so
        // fall back to the behaviour that existed before it: upload and let
        // the server refuse. This keeps a client that ships ahead of its
        // server working rather than stalling every replay on a 404.
        Err(error) if status == Some(404) => {
            record_replay_event(
                diagnostics,
                ReplayEvent {
                    level: DiagnosticLevel::Info,
                    operation: "offer_replay",
                    outcome: DiagnosticOutcome::Skipped,
                    status,
                    duration_ms,
                    bytes: candidate.bytes,
                    detail: Some("backend does not accept offers yet".to_owned()),
                },
            );
            let _ = error;
            return Ok(ReplayOfferOutcome::Send);
        }
        Err(error) => {
            let detail = error
                .server_message()
                .map_or_else(|| error.to_string(), str::to_owned);
            let (level, event_outcome) = if error.is_transient() {
                (DiagnosticLevel::Warn, DiagnosticOutcome::Deferred)
            } else {
                (DiagnosticLevel::Error, DiagnosticOutcome::Failed)
            };
            record_replay_event(
                diagnostics,
                ReplayEvent {
                    level,
                    operation: "offer_replay",
                    outcome: event_outcome,
                    status,
                    duration_ms,
                    bytes: candidate.bytes,
                    detail: Some(detail.clone()),
                },
            );
            return Ok(ReplayOfferOutcome::Unresolved(detail));
        }
    };

    let (level, result, detail) = describe_decision(decision);
    record_replay_event(
        diagnostics,
        ReplayEvent {
            level,
            operation: "offer_replay",
            outcome: result,
            status,
            duration_ms,
            bytes: candidate.bytes,
            detail: Some(detail.to_owned()),
        },
    );
    apply_offer_decision(
        outbox,
        diagnostics,
        candidate,
        decision,
        duration_ms,
        clock(),
    )
}

/// How the diagnostic log reports each answer to an offer.
fn describe_decision(
    decision: ReplayOfferDecision,
) -> (DiagnosticLevel, DiagnosticOutcome, &'static str) {
    match decision {
        ReplayOfferDecision::Want => (
            DiagnosticLevel::Info,
            DiagnosticOutcome::Succeeded,
            "wanted",
        ),
        ReplayOfferDecision::Have => (
            DiagnosticLevel::Info,
            DiagnosticOutcome::Skipped,
            "already stored",
        ),
        ReplayOfferDecision::Never => (
            DiagnosticLevel::Warn,
            DiagnosticOutcome::Failed,
            "refused for good",
        ),
        ReplayOfferDecision::Later => (
            DiagnosticLevel::Info,
            DiagnosticOutcome::Deferred,
            "no evidence yet",
        ),
    }
}

/// Turn the server's answer into a durable local receipt.
pub(super) fn apply_offer_decision(
    outbox: &ObservationOutbox,
    diagnostics: &Diagnostics,
    candidate: &ReplayCandidate<'_>,
    decision: ReplayOfferDecision,
    duration_ms: u64,
    now_millis: i64,
) -> Result<ReplayOfferOutcome, String> {
    match decision {
        ReplayOfferDecision::Want => Ok(ReplayOfferOutcome::Send),
        ReplayOfferDecision::Have => {
            outbox
                .mark_replay_uploaded(candidate.digest, candidate.game_id)
                .map_err(|error| error.to_string())?;
            Ok(ReplayOfferOutcome::Settled)
        }
        ReplayOfferDecision::Never => {
            diagnostics.counters().replay_abandoned();
            abandon_replay(outbox, candidate, now_millis)?;
            Ok(ReplayOfferOutcome::Settled)
        }
        ReplayOfferDecision::Later => {
            diagnostics.counters().replay_deferred();
            let attempts = outbox
                .record_replay_deferral(candidate.digest, candidate.game_id, now_millis)
                .map_err(|error| error.to_string())?;
            if attempts == REPLAY_DEFERRAL_ATTENTION_ATTEMPTS {
                record_replay_event(
                    diagnostics,
                    ReplayEvent {
                        level: DiagnosticLevel::Warn,
                        operation: "offer_replay",
                        outcome: DiagnosticOutcome::Deferred,
                        status: None,
                        duration_ms,
                        bytes: candidate.bytes,
                        detail: Some(format!(
                            "still no evidence after {attempts} offers; remains retryable"
                        )),
                    },
                );
            }
            Ok(ReplayOfferOutcome::Deferred)
        }
    }
}

/// Record the server's "never" so the file is not offered again until the
/// re-check interval lapses (`REPLAY_REJECTION_RECHECK_MILLIS`).
pub(super) fn abandon_replay(
    outbox: &ObservationOutbox,
    candidate: &ReplayCandidate<'_>,
    now_millis: i64,
) -> Result<(), String> {
    outbox
        .mark_replay_rejected(candidate.digest, candidate.game_id, 409, now_millis)
        .map_err(|error| error.to_string())
}
