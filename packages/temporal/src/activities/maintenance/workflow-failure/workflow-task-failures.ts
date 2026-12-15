import { createHash } from "node:crypto";
import * as Sentry from "@sentry/bun";
import type { TemporalNamespace } from "#shared/infra/temporal-namespace.ts";
import type { WorkflowVisibilityClient } from "#shared/infra/workflow-visibility-client.ts";
import { extractWorkflowTaskFailureFromHistory } from "./workflow-task-failure-history.ts";
import {
  workflowExecutionKey,
  type WorkflowTaskFailureCheckpoint,
  type WorkflowTaskFailureCursor,
} from "./workflow-failure-watch-checkpoint.ts";
import {
  DEFAULT_WORKFLOW_FAILURE_RPC_TIMEOUT_MS,
  withWorkflowFailureRpcTimeout,
} from "./workflow-failure-watch-timeout.ts";

const COMPONENT = "temporal-workflow-task-failure-watch";
const VISIBILITY_PAGE_SIZE = 100;
const RUNNING_WORKFLOW_TASK_QUERY = 'ExecutionStatus = "Running"';

// Bound each namespace poll so a large population of long-lived Running
// workflows cannot exhaust the 2-minute activity deadline or flood Errors.
export const MAX_RUNNING_EXECUTIONS_SCANNED = 500;
export const MAX_RUNNING_WORKFLOW_TASK_INSPECTIONS = 100;
export const MAX_WORKFLOW_TASK_FAILURE_REPORTS = 100;
const WORKFLOW_TASK_INSPECTION_CONCURRENCY = 16;
const WORKFLOW_TASK_BATCH_SIZE = 25;

export type WorkflowTaskFailureReport = {
  readonly temporalNamespace: TemporalNamespace;
  readonly workflowId: string;
  readonly runId: string;
  readonly workflowType: string;
  readonly taskQueue: string;
  readonly cause: string;
};

export type WorkflowTaskFailureReporter = (
  failure: WorkflowTaskFailureReport,
) => void;

export type PollWorkflowTaskFailuresOptions = {
  readonly namespace?: TemporalNamespace;
  readonly checkpoint?: WorkflowTaskFailureCheckpoint;
  readonly onCheckpoint?: (checkpoint: WorkflowTaskFailureCheckpoint) => void;
  readonly rpcTimeoutMs?: number;
};

export type PollWorkflowTaskFailuresResult = {
  readonly scanned: number;
  readonly inspected: number;
  readonly reported: number;
  readonly errored: number;
  readonly truncated: boolean;
};

type RunningExecutionSlice = {
  readonly workflowId: string;
  readonly runId: string;
  readonly workflowType: string;
  readonly taskQueue: string;
  readonly startTime: Date;
};

function jsonLog(
  level: "info" | "warning" | "error",
  message: string,
  fields: Record<string, unknown> = {},
): void {
  console.warn(
    JSON.stringify({ level, msg: message, component: COMPONENT, ...fields }),
  );
}

function sanitizeToken(
  value: string,
  maxLength: number,
  fallback: string,
): string {
  const cleaned = value.replaceAll(/[^\w.-]+/g, "_").slice(0, maxLength);
  return cleaned.length > 0 ? cleaned : fallback;
}

/** Deterministic per-execution Errors event ID so retries and repeated polls deduplicate. */
export function workflowTaskFailureEventId(
  namespace: TemporalNamespace,
  workflowId: string,
  runId: string,
): string {
  return createHash("sha256")
    .update(
      `temporal-workflow-task-failure\0${namespace}\0${workflowId}\0${runId}`,
    )
    .digest("hex")
    .slice(0, 32);
}

/** Forward one bounded, privacy-safe Workflow Task failure event to `errors/prod`. */
export function reportWorkflowTaskFailureToErrors(
  failure: WorkflowTaskFailureReport,
): void {
  const workflowType = sanitizeToken(failure.workflowType, 80, "unknown");
  const cause = sanitizeToken(failure.cause, 80, "UNKNOWN");
  try {
    Sentry.captureEvent({
      event_id: workflowTaskFailureEventId(
        failure.temporalNamespace,
        failure.workflowId,
        failure.runId,
      ),
      level: "error",
      message: `Temporal workflow task failed: ${workflowType} (${cause})`,
      fingerprint: [
        "temporal-workflow-task-failure",
        failure.temporalNamespace,
        workflowType,
        failure.taskQueue,
        cause,
      ],
      tags: {
        temporalNamespace: failure.temporalNamespace,
        workflowType,
        workflowId: failure.workflowId,
        runId: failure.runId,
        taskQueue: failure.taskQueue,
        cause,
      },
    });
  } catch {
    // Reporting must never alter failure-watcher progress or checkpointing.
  }
}

function isAfterRunningCursor(
  execution: Pick<RunningExecutionSlice, "startTime" | "workflowId" | "runId">,
  cursor: WorkflowTaskFailureCursor | undefined,
): boolean {
  if (cursor === undefined) return true;
  const executionStartMs = execution.startTime.getTime();
  const cursorStartMs = cursor.startTime.getTime();
  return (
    executionStartMs <= cursorStartMs &&
    (executionStartMs < cursorStartMs ||
      !(cursor.processedExecutionKeys ?? []).includes(
        workflowExecutionKey(execution.workflowId, execution.runId),
      ))
  );
}

function advanceRunningCheckpoint(input: {
  readonly batch: readonly RunningExecutionSlice[];
  readonly chunkErrored: number;
  readonly checkpointBlocked: boolean;
  readonly checkpoint: WorkflowTaskFailureCheckpoint | undefined;
  readonly inspectedExecutions: number;
  readonly reportedFailures: number;
  readonly onCheckpoint:
    | ((checkpoint: WorkflowTaskFailureCheckpoint) => void)
    | undefined;
}): {
  readonly checkpointBlocked: boolean;
  readonly checkpoint: WorkflowTaskFailureCheckpoint;
} {
  const budgetCheckpoint: WorkflowTaskFailureCheckpoint = {
    inspectedExecutions: input.inspectedExecutions,
    reportedFailures: input.reportedFailures,
    ...(input.checkpoint?.cursor === undefined
      ? {}
      : { cursor: input.checkpoint.cursor }),
  };
  if (input.chunkErrored > 0 || input.checkpointBlocked) {
    input.onCheckpoint?.(budgetCheckpoint);
    return { checkpointBlocked: true, checkpoint: budgetCheckpoint };
  }
  const lastExecution = input.batch.at(-1);
  if (lastExecution === undefined || input.onCheckpoint === undefined) {
    return { checkpointBlocked: false, checkpoint: budgetCheckpoint };
  }
  const startTimeMs = lastExecution.startTime.getTime();
  const processedExecutionKeys = new Set(
    input.checkpoint?.cursor?.startTime.getTime() === startTimeMs
      ? (input.checkpoint.cursor.processedExecutionKeys ?? [])
      : [],
  );
  for (const execution of input.batch) {
    if (execution.startTime.getTime() === startTimeMs) {
      processedExecutionKeys.add(
        workflowExecutionKey(execution.workflowId, execution.runId),
      );
    }
  }
  const nextCheckpoint: WorkflowTaskFailureCheckpoint = {
    inspectedExecutions: input.inspectedExecutions,
    reportedFailures: input.reportedFailures,
    cursor: {
      startTime: lastExecution.startTime,
      workflowId: lastExecution.workflowId,
      runId: lastExecution.runId,
      processedExecutionKeys: [...processedExecutionKeys],
    },
  };
  input.onCheckpoint(nextCheckpoint);
  return { checkpointBlocked: false, checkpoint: nextCheckpoint };
}

type InspectBatchOutcome = {
  readonly inspected: number;
  readonly reported: number;
  readonly errored: number;
  readonly truncated: boolean;
  readonly checkpointBlocked: boolean;
  readonly checkpoint: WorkflowTaskFailureCheckpoint | undefined;
};

async function inspectRunningBatch(input: {
  readonly client: WorkflowVisibilityClient;
  readonly namespace: TemporalNamespace;
  readonly batch: readonly RunningExecutionSlice[];
  readonly report: WorkflowTaskFailureReporter;
  readonly rpcTimeoutMs: number;
  readonly checkpointBlocked: boolean;
  readonly checkpoint: WorkflowTaskFailureCheckpoint | undefined;
  readonly inspectedConsumed: number;
  readonly reportedConsumed: number;
  readonly onCheckpoint:
    | ((checkpoint: WorkflowTaskFailureCheckpoint) => void)
    | undefined;
}): Promise<InspectBatchOutcome> {
  let inspected = 0;
  let reported = 0;
  let errored = 0;
  let truncated = false;
  let checkpointBlocked = input.checkpointBlocked;
  let checkpoint = input.checkpoint;
  let inspectedConsumed = input.inspectedConsumed;
  let reportedConsumed = input.reportedConsumed;

  for (
    let start = 0;
    start < input.batch.length;
    start += WORKFLOW_TASK_INSPECTION_CONCURRENCY
  ) {
    const chunk = input.batch.slice(
      start,
      start + WORKFLOW_TASK_INSPECTION_CONCURRENCY,
    );
    const outcomes = await Promise.all(
      chunk.map(async (execution) => {
        try {
          const handle = input.client.workflow.getHandle(
            execution.workflowId,
            execution.runId,
          );
          const history = await withWorkflowFailureRpcTimeout(
            handle.fetchHistory(),
            "fetch-workflow-task-history",
            input.rpcTimeoutMs,
          );
          return {
            ok: true as const,
            execution,
            cause: extractWorkflowTaskFailureFromHistory(history),
          };
        } catch (error: unknown) {
          const message =
            error instanceof Error ? error.message : String(error);
          jsonLog(
            "warning",
            "failed to inspect running workflow history for workflow task failures; skipping",
            {
              temporalNamespace: input.namespace,
              workflowId: execution.workflowId,
              runId: execution.runId,
              workflowType: execution.workflowType,
              error: message,
            },
          );
          return { ok: false as const, execution };
        }
      }),
    );

    let chunkErrored = 0;
    for (const outcome of outcomes) {
      if (!outcome.ok) {
        chunkErrored += 1;
        errored += 1;
        continue;
      }
      if (outcome.cause === undefined) {
        continue;
      }
      if (reportedConsumed >= MAX_WORKFLOW_TASK_FAILURE_REPORTS) {
        truncated = true;
        continue;
      }
      input.report({
        temporalNamespace: input.namespace,
        workflowId: outcome.execution.workflowId,
        runId: outcome.execution.runId,
        workflowType: outcome.execution.workflowType,
        taskQueue: outcome.execution.taskQueue,
        cause: outcome.cause,
      });
      reported += 1;
      reportedConsumed += 1;
    }

    inspected += chunk.length;
    inspectedConsumed += chunk.length;
    const progress = advanceRunningCheckpoint({
      batch: chunk,
      chunkErrored,
      checkpointBlocked,
      checkpoint,
      inspectedExecutions: inspectedConsumed,
      reportedFailures: reportedConsumed,
      onCheckpoint: input.onCheckpoint,
    });
    checkpointBlocked = progress.checkpointBlocked;
    checkpoint = progress.checkpoint;
  }

  return {
    inspected,
    reported,
    errored,
    truncated,
    checkpointBlocked,
    checkpoint,
  };
}

function isEligibleRunningInfo(
  info: {
    readonly workflowId: string;
    readonly runId: string;
    readonly type: string;
    readonly taskQueue: string;
    readonly historyLength?: number;
    readonly startTime: Date;
  },
  cursor: WorkflowTaskFailureCursor | undefined,
): RunningExecutionSlice | undefined {
  const execution: RunningExecutionSlice = {
    workflowId: info.workflowId,
    runId: info.runId,
    workflowType: info.type,
    taskQueue: info.taskQueue,
    startTime: info.startTime,
  };
  if (!isAfterRunningCursor(execution, cursor)) return undefined;
  // Events 1..3 are WorkflowExecutionStarted, WorkflowTaskScheduled, and
  // WorkflowTaskStarted; no WorkflowTaskFailed/TimedOut can exist below 4.
  if (typeof info.historyLength === "number" && info.historyLength < 4) {
    return undefined;
  }
  return execution;
}

/**
 * Bounded, cursor-checkpointed Visibility + History scan for `Running`
 * workflow executions that experienced non-benign Workflow Task failures or
 * timeouts.
 */
export async function pollWorkflowTaskFailuresOnce(
  client: WorkflowVisibilityClient,
  report: WorkflowTaskFailureReporter,
  options: PollWorkflowTaskFailuresOptions = {},
): Promise<PollWorkflowTaskFailuresResult> {
  const namespace = options.namespace ?? "prod";
  const rpcTimeoutMs =
    options.rpcTimeoutMs ?? DEFAULT_WORKFLOW_FAILURE_RPC_TIMEOUT_MS;
  let inspectedConsumed = options.checkpoint?.inspectedExecutions ?? 0;
  let reportedConsumed = options.checkpoint?.reportedFailures ?? 0;
  let checkpoint = options.checkpoint;
  let checkpointBlocked = false;
  let scanned = 0;
  let inspected = 0;
  let reported = 0;
  let errored = 0;
  let truncated = false;
  const pendingBatch: RunningExecutionSlice[] = [];

  const flushBatch = async (): Promise<void> => {
    if (pendingBatch.length === 0) return;
    const outcome = await inspectRunningBatch({
      client,
      namespace,
      batch: pendingBatch.splice(0),
      report,
      rpcTimeoutMs,
      checkpointBlocked,
      checkpoint,
      inspectedConsumed,
      reportedConsumed,
      onCheckpoint: options.onCheckpoint,
    });
    inspected += outcome.inspected;
    reported += outcome.reported;
    errored += outcome.errored;
    truncated ||= outcome.truncated;
    checkpointBlocked = outcome.checkpointBlocked;
    checkpoint = outcome.checkpoint;
    inspectedConsumed += outcome.inspected;
    reportedConsumed += outcome.reported;
  };

  const iterator = client.workflow
    .list({
      query: RUNNING_WORKFLOW_TASK_QUERY,
      pageSize: VISIBILITY_PAGE_SIZE,
    })
    [Symbol.asyncIterator]();

  for (;;) {
    const next = await withWorkflowFailureRpcTimeout(
      iterator.next(),
      "visibility-running-list-next",
      rpcTimeoutMs,
    );
    if (next.done === true) break;

    const info = next.value;
    if (info.status.name !== "RUNNING") continue;
    if (scanned >= MAX_RUNNING_EXECUTIONS_SCANNED) {
      truncated = true;
      break;
    }
    scanned += 1;

    const execution = isEligibleRunningInfo(info, checkpoint?.cursor);
    if (execution === undefined) continue;
    if (
      reportedConsumed >= MAX_WORKFLOW_TASK_FAILURE_REPORTS ||
      inspectedConsumed + pendingBatch.length >=
        MAX_RUNNING_WORKFLOW_TASK_INSPECTIONS
    ) {
      truncated = true;
      break;
    }

    pendingBatch.push(execution);
    if (pendingBatch.length === WORKFLOW_TASK_BATCH_SIZE) {
      await flushBatch();
    }
  }

  await flushBatch();

  if (errored === inspected && errored > 0) {
    throw new Error(
      `workflow-task-failure-watch could not inspect history for any of ${String(inspected)} running execution(s) (${String(errored)} errored); treating as a systematic failure so Temporal retries.`,
    );
  }

  jsonLog("info", "workflow-task-failure-watch poll complete", {
    temporalNamespace: namespace,
    scanned,
    inspected,
    reported,
    errored,
    truncated,
  });

  return { scanned, inspected, reported, errored, truncated };
}
