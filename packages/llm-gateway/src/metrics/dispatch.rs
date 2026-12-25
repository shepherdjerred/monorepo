use super::TelemetryPipeline;
use crate::archive::ArchiveClient;
use crate::otel::OtlpTraceExporter;
use crate::types::{CapturedTurn, GatewayStore, QuotaSnapshot};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{OwnedSemaphorePermit, mpsc};
use tokio_util::sync::CancellationToken;

#[derive(Debug, Clone)]
pub enum TelemetryEvent {
    Turn(Box<CapturedTurn>),
    Quota(QuotaSnapshot),
}

/// An event, with its share of the memory for bodies.
pub(super) type QueuedEvent = (TelemetryEvent, Option<OwnedSemaphorePermit>);

impl TelemetryPipeline {
    /// Count `turn` and queue it, after waiting up to `patience` for room for its bodies.
    pub(super) async fn queue_turn(&self, mut turn: CapturedTurn, patience: Duration) {
        self.metrics.record_turn(&turn);
        let cuts = &self.metrics.body_cuts;
        let held = self.bodies.hold(&mut turn, cuts, patience).await;
        let event = TelemetryEvent::Turn(Box::new(turn));
        if let Err(err) = self.sender.try_send((event, held)) {
            tracing::warn!(error = %err, "telemetry queue full or closed; dropping turn event");
        }
    }
}

/// Write out events until all senders are gone, or until `finish` and the queue is empty.
pub(super) async fn dispatch_queued(
    mut receiver: mpsc::Receiver<QueuedEvent>,
    finish: CancellationToken,
    store: Arc<dyn GatewayStore>,
    archive: ArchiveClient,
    otlp: OtlpTraceExporter,
) {
    loop {
        tokio::select! {
            event = receiver.recv() => {
                let Some((event, _held)) = event else { break };
                dispatch_event(&store, &archive, &otlp, event).await;
            }
            () = finish.cancelled(), if !receiver.is_closed() => receiver.close(),
        }
    }
}

pub(super) async fn dispatch_event(
    store: &Arc<dyn GatewayStore>,
    archive: &ArchiveClient,
    otlp: &OtlpTraceExporter,
    event: TelemetryEvent,
) {
    match event {
        TelemetryEvent::Turn(turn) => {
            let turn = archive.redact(*turn);
            let archive_result = match archive.archive_and_record(&turn, store.as_ref()).await {
                Ok(res) => Some(res),
                Err(err) => {
                    tracing::warn!(
                        trace_id = %turn.trace_id,
                        span_id = %turn.span_id,
                        error = %err,
                        "failed to archive LLM turn"
                    );
                    None
                }
            };

            if let Err(err) = otlp.export_turn(&turn, archive_result.as_ref()).await {
                tracing::warn!(
                    trace_id = %turn.trace_id,
                    span_id = %turn.span_id,
                    error = %err,
                    "failed to export OTLP span"
                );
            }
        }
        TelemetryEvent::Quota(snapshot) => {
            if let Err(err) = store.upsert_quota_snapshot(snapshot).await {
                tracing::warn!(error = %err, "failed to persist quota snapshot");
            }
        }
    }
}
