import { Counter, Gauge } from "prom-client";
import type { TemporalNamespace } from "#shared/infra/temporal-namespace.ts";
import type { RerunAssessment } from "#shared/schedule-reruns/types.ts";
import { register } from "#observability/metrics.ts";

// Labels are bounded: only schedules that opt in to reruns appear, and
// `reason` is the RerunRefusal vocabulary.
const LABELS = ["temporal_namespace", "schedule_id"] as const;

export const temporalScheduleRerunsStartedTotal = new Counter({
  name: "temporal_schedule_reruns_started_total",
  help: "Rerun triggers the Temporal server accepted after a transient schedule failure",
  labelNames: LABELS,
  registers: [register],
});

const temporalScheduleRerunPending = new Gauge({
  name: "temporal_schedule_rerun_pending",
  help: "1 while the latest run failed and a rerun is due within the declared budget",
  labelNames: LABELS,
  registers: [register],
});

const temporalScheduleRerunExhausted = new Gauge({
  name: "temporal_schedule_rerun_exhausted",
  help: "1 while the latest run failed and every declared rerun of this slot is used",
  labelNames: LABELS,
  registers: [register],
});

const temporalScheduleRerunRefused = new Gauge({
  name: "temporal_schedule_rerun_refused",
  help: "1 while the latest run failed and will not be rerun, by reason",
  labelNames: [...LABELS, "reason"] as const,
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
    const labels = { temporal_namespace: namespace, schedule_id: scheduleId };
    const pending = decision.kind === "pending" || decision.kind === "rerun";
    temporalScheduleRerunPending.set(labels, pending ? 1 : 0);
    temporalScheduleRerunExhausted.set(
      labels,
      decision.kind === "exhausted" ? 1 : 0,
    );
    if (decision.kind === "refused")
      temporalScheduleRerunRefused.set(
        { ...labels, reason: decision.reason },
        1,
      );
  }
}
