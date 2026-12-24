import {
  ActivityFailure,
  ApplicationFailure,
  CancelledFailure,
  ChildWorkflowFailure,
  RetryState,
  TerminatedFailure,
  TimeoutFailure,
} from "@temporalio/common";
import type { ScheduleExecutionResult } from "#activities/ops/schedules/execution.ts";
import {
  currentSlot,
  type RerunnableSchedule,
} from "#schedules/reruns/policy.ts";
import type {
  RerunAssessment,
  RerunDecision,
  RerunRefusal,
  TriggerRerunInput,
  TriggerRerunResult,
} from "#shared/schedule-reruns/types.ts";

type FailureVerdict =
  | "transient"
  | "operator_stopped"
  | "non_retryable"
  | "not_transient";

const MAX_CAUSES = 16;

/**
 * Bun reports a failed connection as a `TypeError`, the same type as a coding
 * mistake, so the errno that starts its message has to match too.
 */
const CONNECTION_FAILURE = /^(?:ECONNREFUSED|ECONNRESET|ETIMEDOUT): /u;

function causeChain(failure: unknown): Error[] {
  const chain: Error[] = [];
  let current = failure;
  while (current instanceof Error && chain.length < MAX_CAUSES) {
    chain.push(current);
    current = current.cause;
  }
  return chain;
}

function forbidsRetry(failure: Error): boolean {
  if (failure instanceof ApplicationFailure)
    return failure.nonRetryable === true;
  return (
    (failure instanceof ActivityFailure ||
      failure instanceof ChildWorkflowFailure) &&
    failure.retryState === RetryState.NON_RETRYABLE_FAILURE
  );
}

function isTransient(root: Error): boolean {
  if (root instanceof TimeoutFailure) return true;
  if (!(root instanceof ApplicationFailure)) return false;
  return (
    root.type === "TimeoutError" ||
    // The SDK's own type for an Activity its worker abandoned on a redeploy.
    root.type === "WorkerShutdown" ||
    (root.type === "TypeError" && CONNECTION_FAILURE.test(root.message))
  );
}

/**
 * Classify the failure Temporal recorded for a closed run. Only a timeout, a
 * failed connection or a worker shutdown at the root is transient. A plain `Error`, including
 * one that wraps an HTTP status or a quota message, is not.
 */
export function classifyRunFailure(failure: unknown): FailureVerdict {
  const chain = causeChain(failure);
  if (
    chain.some(
      (cause) =>
        cause instanceof CancelledFailure || cause instanceof TerminatedFailure,
    )
  )
    return "operator_stopped";
  if (chain.some((cause) => forbidsRetry(cause))) return "non_retryable";
  const root = chain.at(-1);
  return root !== undefined && isTransient(root)
    ? "transient"
    : "not_transient";
}

export type ScheduleAction = {
  scheduledAt: Date;
  takenAt: Date;
  workflowId: string;
  runId: string;
};

export type ScheduleSnapshot = {
  paused: boolean;
  /** Oldest first, and at most the ten the server keeps. */
  recentActions: readonly ScheduleAction[];
  runningRunIds: readonly string[];
  nextSlot: Date | undefined;
};

/** The five Temporal calls a rerun needs. None lists workflow visibility. */
export type ScheduleRerunServer = {
  /** `undefined` when the schedule does not exist. */
  describeSchedule: (id: string) => Promise<ScheduleSnapshot | undefined>;
  describeRun: (
    workflowId: string,
    runId: string,
  ) => Promise<ScheduleExecutionResult>;
  /** The failure recorded in the closed run's history. */
  readFailure: (workflowId: string, runId: string) => Promise<unknown>;
  /** Trigger the schedule with overlap policy SKIP. */
  trigger: (id: string) => Promise<void>;
};

const IDLE: RerunDecision = { kind: "idle" };

function refused(reason: RerunRefusal): RerunDecision {
  return { kind: "refused", reason };
}

/** Decide from the schedule's own record, once the failure is known transient. */
function spendBudget(
  schedule: RerunnableSchedule,
  snapshot: ScheduleSnapshot,
  failed: { runId: string; closedAt: Date },
  now: Date,
): RerunDecision {
  // A triggered action is recorded at the moment of the trigger, never at a
  // slot. Everything after the slot is a rerun, including an operator's.
  const slot = currentSlot(schedule, now);
  const reruns = snapshot.recentActions.filter(
    (action) => action.scheduledAt > slot,
  ).length;
  if (reruns >= schedule.maxReruns) return { kind: "exhausted", reruns };
  const eligibleAt = new Date(failed.closedAt.getTime() + schedule.delayMs);
  if (now < eligibleAt)
    return { kind: "pending", eligibleAt: eligibleAt.toISOString() };
  const latestEnd = now.getTime() + schedule.executionTimeoutMs;
  if (
    snapshot.nextSlot === undefined ||
    latestEnd >= snapshot.nextSlot.getTime()
  )
    return refused("next_slot_too_close");
  return {
    kind: "rerun",
    failedRunId: failed.runId,
    rerunNumber: reruns + 1,
  };
}

/** The verdict a run's status alone settles, or `undefined` for a failure. */
function decideFromStatus(
  status: ScheduleExecutionResult["status"],
): RerunDecision | undefined {
  switch (status) {
    case "FAILED":
    case "TIMED_OUT":
      return undefined;
    case "COMPLETED":
    case "RUNNING":
    case "PAUSED":
      return IDLE;
    case "CANCELLED":
    case "TERMINATED":
      return refused("operator_stopped");
    case "MISSING":
    case "UNKNOWN":
    case "UNSPECIFIED":
    case "CONTINUED_AS_NEW":
      return refused("outcome_unknown");
  }
}

async function decide(
  server: ScheduleRerunServer,
  schedule: RerunnableSchedule,
  now: Date,
): Promise<RerunDecision> {
  const snapshot = await server.describeSchedule(schedule.id);
  if (snapshot === undefined) return refused("schedule_missing");
  const latest = snapshot.recentActions.toSorted(
    (left, right) => right.takenAt.getTime() - left.takenAt.getTime(),
  )[0];
  if (latest === undefined) return IDLE;
  // The server's list of running actions can lag, and only towards caution.
  if (snapshot.runningRunIds.some((runId) => runId !== latest.runId))
    return IDLE;
  const run = await server.describeRun(latest.workflowId, latest.runId);
  const settled = decideFromStatus(run.status);
  if (settled !== undefined) return settled;
  if (snapshot.paused) return refused("paused");
  if (run.closedAt === undefined) return refused("outcome_unknown");
  if (latest.scheduledAt < currentSlot(schedule, now))
    return refused("earlier_slot");
  const verdict = classifyRunFailure(
    await server.readFailure(latest.workflowId, latest.runId),
  );
  if (verdict !== "transient") return refused(verdict);
  const failed = { runId: latest.runId, closedAt: new Date(run.closedAt) };
  return spendBudget(schedule, snapshot, failed, now);
}

/** Assess one schedule at a time, so a tick is never a burst of requests. */
export async function assessReruns(
  server: ScheduleRerunServer,
  schedules: readonly RerunnableSchedule[],
  now: Date,
): Promise<RerunAssessment[]> {
  const assessments: RerunAssessment[] = [];
  for (const schedule of schedules)
    assessments.push({
      scheduleId: schedule.id,
      decision: await decide(server, schedule, now),
    });
  return assessments;
}

/**
 * Trigger one rerun, but only if a fresh read still calls for it after the same
 * failed run. A run that has started since is already in that read.
 */
export async function triggerRerun(
  server: ScheduleRerunServer,
  schedules: readonly RerunnableSchedule[],
  input: TriggerRerunInput,
  now: Date,
): Promise<TriggerRerunResult> {
  const schedule = schedules.find(({ id }) => id === input.scheduleId);
  if (schedule === undefined) return { started: false };
  const decision = await decide(server, schedule, now);
  if (decision.kind !== "rerun" || decision.failedRunId !== input.failedRunId)
    return { started: false };
  await server.trigger(schedule.id);
  return { started: true };
}
