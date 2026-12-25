import type { TemporalNamespace } from "#shared/infra/temporal-namespace.ts";
import type { RerunAssessment } from "#shared/schedule-reruns/types.ts";
import { Counter, Gauge } from "prom-client";
import { register } from "./metrics.ts";

const labels = ["temporal_namespace", "schedule_id", "workflow_type"] as const;

export const temporalScheduleRunning = new Gauge({
  name: "temporal_schedule_running",
  help: "A scheduled action is currently observed running by Workflow Describe",
  labelNames: labels,
  registers: [register],
});

export const temporalScheduleLastTerminalFailed = new Gauge({
  name: "temporal_schedule_last_terminal_failed",
  help: "Latest observed terminal scheduled action failed; a running successor does not clear it",
  labelNames: labels,
  registers: [register],
});
export const temporalScheduleHealthUnknown = new Gauge({
  name: "temporal_schedule_health_unknown",
  help: "Current scheduled-action outcome evidence is incomplete or missing",
  labelNames: labels,
  registers: [register],
});
export const temporalScheduleLastSuccessTimestampSeconds = new Gauge({
  name: "temporal_schedule_last_success_timestamp_seconds",
  help: "Latest completed scheduled action observed in retained execution evidence",
  labelNames: labels,
  registers: [register],
});
export const temporalScheduleObservationTimestampSeconds = new Gauge({
  name: "temporal_schedule_observation_timestamp_seconds",
  help: "Timestamp of the most recent successful Schedule inventory and outcome inspection",
  labelNames: labels,
  registers: [register],
});

// Labels are bounded: only schedules that opt in to reruns appear, and
// `reason` is the RerunRefusal vocabulary.
const RERUN_LABELS = ["temporal_namespace", "schedule_id"] as const;

export const temporalScheduleRerunsStartedTotal = new Counter({
  name: "temporal_schedule_reruns_started_total",
  help: "Rerun triggers the Temporal server accepted after a transient schedule failure",
  labelNames: RERUN_LABELS,
  registers: [register],
});

const temporalScheduleRerunPending = new Gauge({
  name: "temporal_schedule_rerun_pending",
  help: "1 while the latest run failed and a rerun is due within the declared budget",
  labelNames: RERUN_LABELS,
  registers: [register],
});

const temporalScheduleRerunExhausted = new Gauge({
  name: "temporal_schedule_rerun_exhausted",
  help: "1 while the latest run failed and every declared rerun of this slot is used",
  labelNames: RERUN_LABELS,
  registers: [register],
});

const temporalScheduleRerunRefused = new Gauge({
  name: "temporal_schedule_rerun_refused",
  help: "1 while the latest run failed and will not be rerun, by reason",
  labelNames: [...RERUN_LABELS, "reason"] as const,
  registers: [register],
});

export function clearRerunState(): void {
  temporalScheduleRerunPending.reset();
  temporalScheduleRerunExhausted.reset();
  temporalScheduleRerunRefused.reset();
}

/** Replace every series in one synchronous block so a scrape sees one tick. */
export function publishRerunState(
  namespace: TemporalNamespace,
  assessments: readonly RerunAssessment[],
): void {
  clearRerunState();
  for (const { scheduleId, decision } of assessments) {
    const rerunLabels = {
      temporal_namespace: namespace,
      schedule_id: scheduleId,
    };
    const pending = decision.kind === "pending" || decision.kind === "rerun";
    temporalScheduleRerunPending.set(rerunLabels, pending ? 1 : 0);
    temporalScheduleRerunExhausted.set(
      rerunLabels,
      decision.kind === "exhausted" ? 1 : 0,
    );
    if (decision.kind === "refused")
      temporalScheduleRerunRefused.set(
        { ...rerunLabels, reason: decision.reason },
        1,
      );
  }
}
