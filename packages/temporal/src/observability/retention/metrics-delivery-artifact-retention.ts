import { Counter, Gauge } from "prom-client";
import type { ArtifactRetentionReport } from "#shared/delivery-artifact-retention/types.ts";
import { register } from "#observability/metrics.ts";

// Labels are bounded: `prefix` is the small set of archive producers (one per
// static site), `verdict` is Delivery's retention vocabulary and `state` folds
// it to retained, too-young or candidate.
const LABELS = ["prefix", "state", "verdict"] as const;

export const deliveryArtifactRetentionObjects = new Gauge({
  name: "delivery_artifact_retention_objects",
  help: "delivery-artifacts objects at the last retention pass, by producer and retention verdict",
  labelNames: LABELS,
  registers: [register],
});

export const deliveryArtifactRetentionBytes = new Gauge({
  name: "delivery_artifact_retention_bytes",
  help: "delivery-artifacts logical bytes at the last retention pass, by producer and retention verdict",
  labelNames: LABELS,
  registers: [register],
});

export const deliveryArtifactRetentionDeletedObjects = new Counter({
  name: "delivery_artifact_retention_deleted_objects_total",
  help: "delivery-artifacts objects the retention pass deleted",
  registers: [register],
});

export const deliveryArtifactRetentionDeletedBytes = new Counter({
  name: "delivery_artifact_retention_deleted_bytes_total",
  help: "delivery-artifacts logical bytes the retention pass deleted",
  registers: [register],
});

export const deliveryArtifactRetentionFailed = new Gauge({
  name: "delivery_artifact_retention_failed",
  help: "1 when the last retention pass was blocked or could not finish its deletes",
  registers: [register],
});

export const deliveryArtifactRetentionLastRun = new Gauge({
  name: "delivery_artifact_retention_last_run_timestamp_seconds",
  help: "Completion time of the last retention pass, by the mode it ran in",
  labelNames: ["mode"] as const,
  registers: [register],
});

function stateOf(verdict: string): string {
  if (verdict === "too-young") return verdict;
  return verdict.startsWith("candidate-") ? "candidate" : "retained";
}

export function publishRetentionGauges(report: ArtifactRetentionReport): void {
  deliveryArtifactRetentionObjects.reset();
  deliveryArtifactRetentionBytes.reset();
  for (const { prefix, verdict, objects, bytes } of report.totals) {
    const labels = { prefix, verdict, state: stateOf(verdict) };
    deliveryArtifactRetentionObjects.set(labels, objects);
    deliveryArtifactRetentionBytes.set(labels, bytes);
  }
  deliveryArtifactRetentionFailed.set(report.failure === undefined ? 0 : 1);
  deliveryArtifactRetentionLastRun.set(
    { mode: report.mode },
    Date.now() / 1000,
  );
}
