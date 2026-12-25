//! Delivering one replay: the offer, then the upload when it is wanted.

use scout_client_core::backend::BackendError;
use scout_client_core::backend::ScoutBackendClient;
use scout_client_core::credentials::DeviceCredential;
use scout_client_core::diagnostics::DiagnosticLevel;
use scout_client_core::diagnostics::DiagnosticOutcome;
use scout_client_core::diagnostics::Diagnostics;
use scout_client_core::outbox::ObservationOutbox;

use super::event::{ReplayEvent, record_replay_event};
use super::offer::{ReplayOfferOutcome, offer_replay};
use super::{ReplayCandidate, ReplayClock};

/// What one upload attempt settled.
pub(super) enum ReplayDelivery {
    /// Stored or rejected; the file needs no attention until a re-check.
    Settled,
    /// The backend said "not yet"; leave the file for a later scan.
    Deferred,
    /// Neither: the scan records the reason and moves to the next file.
    Unresolved(String),
}

/// Offer one replay to the backend and classify what came back.
///
/// Returns `Err` only when the local outbox cannot record the outcome, which
/// is a broken local invariant rather than a delivery result.
pub(super) async fn deliver_replay(
    backend: &ScoutBackendClient,
    outbox: &ObservationOutbox,
    credential: &DeviceCredential,
    diagnostics: &Diagnostics,
    candidate: &ReplayCandidate<'_>,
    clock: &ReplayClock<'_>,
) -> Result<ReplayDelivery, String> {
    match offer_replay(backend, outbox, credential, diagnostics, candidate, clock).await? {
        ReplayOfferOutcome::Send => {}
        ReplayOfferOutcome::Settled => return Ok(ReplayDelivery::Settled),
        ReplayOfferOutcome::Deferred => return Ok(ReplayDelivery::Deferred),
        ReplayOfferOutcome::Unresolved(detail) => {
            return Ok(ReplayDelivery::Unresolved(detail));
        }
    }
    diagnostics.counters().replay_attempted();
    let started = std::time::Instant::now();
    let outcome = backend
        .upload_replay(
            credential,
            candidate.game_id,
            candidate.digest,
            candidate.platform_id,
            candidate.path,
        )
        .await;
    let elapsed = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
    let status = outcome.as_ref().err().and_then(BackendError::status);
    diagnostics.counters().http_response(status);

    let Err(error) = outcome else {
        diagnostics.counters().replay_uploaded();
        record_replay_event(
            diagnostics,
            ReplayEvent {
                level: DiagnosticLevel::Info,
                operation: "upload_replay",
                outcome: DiagnosticOutcome::Succeeded,
                status,
                duration_ms: elapsed,
                bytes: candidate.bytes,
                detail: None,
            },
        );
        outbox
            .mark_replay_uploaded(candidate.digest, candidate.game_id)
            .map_err(|error| error.to_string())?;
        return Ok(ReplayDelivery::Settled);
    };

    // The server's own words when it gave them, since a bare status has
    // repeatedly proven to be the least useful half of the answer.
    let detail = error
        .server_message()
        .map_or_else(|| error.to_string(), str::to_owned);

    if error.replay_should_be_deferred() {
        // The offer already cleared this replay, so a 409 here is a race —
        // another device holding the claim — not missing evidence. It is not
        // counted against the evidence tally the offer keeps.
        diagnostics.counters().replay_deferred();
        record_replay_event(
            diagnostics,
            ReplayEvent {
                level: DiagnosticLevel::Info,
                operation: "upload_replay",
                outcome: DiagnosticOutcome::Deferred,
                status,
                duration_ms: elapsed,
                bytes: candidate.bytes,
                detail: Some(detail),
            },
        );
        return Ok(ReplayDelivery::Deferred);
    }

    let Some(terminal) = error.terminal_replay_rejection_status() else {
        // Anything else used to return, which skipped every remaining replay
        // in the directory. One unhappy file must not decide the fate of the
        // whole scan.
        let (level, event_outcome) = if error.is_transient() {
            (DiagnosticLevel::Warn, DiagnosticOutcome::Deferred)
        } else {
            (DiagnosticLevel::Error, DiagnosticOutcome::Failed)
        };
        record_replay_event(
            diagnostics,
            ReplayEvent {
                level,
                operation: "upload_replay",
                outcome: event_outcome,
                status,
                duration_ms: elapsed,
                bytes: candidate.bytes,
                detail: Some(detail.clone()),
            },
        );
        return Ok(ReplayDelivery::Unresolved(detail));
    };

    diagnostics.counters().replay_rejected();
    record_replay_event(
        diagnostics,
        ReplayEvent {
            level: DiagnosticLevel::Error,
            operation: "upload_replay",
            outcome: DiagnosticOutcome::Failed,
            status: Some(terminal),
            duration_ms: elapsed,
            bytes: candidate.bytes,
            detail: Some(detail),
        },
    );
    outbox
        .mark_replay_rejected(candidate.digest, candidate.game_id, terminal, clock())
        .map_err(|outbox_error| outbox_error.to_string())?;
    Ok(ReplayDelivery::Settled)
}
