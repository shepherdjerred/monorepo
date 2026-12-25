import type { ScheduleOverlapPolicy } from "@temporalio/client";
import type { Duration } from "@temporalio/common";
import type { TaskQueue } from "#shared/task-queues.ts";
import type { TemporalNamespace } from "#shared/infra/temporal-namespace.ts";

export type CatchupWindow = "1 minute" | "5 minutes" | "1 hour" | "12 hours";

/**
 * Opt-in for `temporal-schedule-reruns` to run this schedule again after a
 * transient failure, instead of leaving it failed until its next slot.
 *
 * Declare it only when a second run is safe after any partial first run,
 * including a write whose result was never seen. `delay` must be longer than
 * the longest Activity start-to-close timeout, so an Activity the failed run
 * left behind has ended. `#schedules/reruns/policy.ts` checks the rest.
 */
export type RerunAfterFailure = {
  maxReruns: 1 | 2 | 3;
  delay: "15 minutes" | "30 minutes" | "1 hour";
};

/** The usual budget for a daily job: two reruns, half an hour apart. */
export const RERUN_DAILY_JOB: RerunAfterFailure = {
  maxReruns: 2,
  delay: "30 minutes",
};

export type ScheduleTiming =
  | {
      kind: "cron";
      expression: string;
      timezone: string;
    }
  | {
      kind: "interval";
      every: Duration;
      offset?: Duration;
    };

export type ScheduleDefinition = {
  namespace: TemporalNamespace;
  id: string;
  workflowType: string;
  args: unknown[];
  timing: ScheduleTiming;
  taskQueue: TaskQueue;
  overlap: ScheduleOverlapPolicy;
  memo: string;
  workflowExecutionTimeout?: Duration;
  // Server-outage replay margin. Omit to inherit CATCHUP_RELAXED; set
  // CATCHUP_TIGHT on time-of-day home automation that should skip rather than
  // fire late. See the CATCHUP_* constants in schedule-definitions.ts.
  catchupWindow?: CatchupWindow;
  /** Omitted means a failed run is never run again before the next slot. */
  rerunAfterFailure?: RerunAfterFailure;
  requiredEnvironment?: readonly string[];
  requiredPresentEnvironment?: readonly string[];
  initialPauseNote?: string;
  /** Exact retired automatic pauses this declaration may clear. */
  retiredPauseNotes?: readonly string[];
};

export type ScheduleSourceDefinition = Omit<ScheduleDefinition, "namespace"> & {
  namespace?: TemporalNamespace;
};

export function schedulesInNamespace(
  namespace: TemporalNamespace,
  schedules: readonly ScheduleSourceDefinition[],
): ScheduleDefinition[] {
  return schedules.map((schedule) => ({
    ...schedule,
    namespace: schedule.namespace ?? namespace,
  }));
}
