use super::TelemetryEvent;
use crate::archive::ArchiveClient;
use crate::otel::OtlpTraceExporter;
use crate::types::GatewayStore;
use std::sync::Arc;

pub(super) async fn dispatch_event(
    store: &Arc<dyn GatewayStore>,
    archive: &ArchiveClient,
    otlp: &OtlpTraceExporter,
    event: TelemetryEvent,
) {
    match event {
        TelemetryEvent::Turn(turn) => {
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
        TelemetryEvent::BudgetRejected { .. } => {}
    }
}
