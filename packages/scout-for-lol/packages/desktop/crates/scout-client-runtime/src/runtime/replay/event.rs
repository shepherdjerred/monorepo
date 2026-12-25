//! The diagnostic record of one thing that happened to one replay.

use scout_client_core::diagnostics::DiagnosticCategory;
use scout_client_core::diagnostics::DiagnosticEvent;
use scout_client_core::diagnostics::DiagnosticLevel;
use scout_client_core::diagnostics::DiagnosticOutcome;
use scout_client_core::diagnostics::Diagnostics;

/// One thing that happened to one replay.
///
/// The game id and digest are deliberately absent: they identify a player's
/// match, and the counters plus status already answer what diagnostics are for.
pub(super) struct ReplayEvent {
    pub(super) level: DiagnosticLevel,
    pub(super) operation: &'static str,
    pub(super) outcome: DiagnosticOutcome,
    pub(super) status: Option<u16>,
    pub(super) duration_ms: u64,
    pub(super) bytes: u64,
    pub(super) detail: Option<String>,
}

pub(super) fn record_replay_event(diagnostics: &Diagnostics, event: ReplayEvent) {
    let mut record = DiagnosticEvent::new(
        event.level,
        DiagnosticCategory::Replay,
        event.operation,
        event.outcome,
    )
    .with_duration_ms(event.duration_ms)
    .with_bytes(event.bytes);
    if let Some(status) = event.status {
        record = record.with_status(status);
    }
    if let Some(detail) = event.detail {
        record = record.with_detail(detail);
    }
    diagnostics.record(record);
}
