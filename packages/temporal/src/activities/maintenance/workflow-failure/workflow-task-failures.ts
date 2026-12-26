import { createHash } from "node:crypto";
import * as Sentry from "@sentry/bun";
import { withoutActivityTags } from "#observability/activity-errors.ts";
import type { TemporalNamespace } from "#shared/infra/temporal-namespace.ts";
import type { WorkflowVisibilityClient } from "#shared/infra/workflow-visibility-client.ts";
import {
  workflowExecutionKey,
  type WorkflowTaskFailureCheckpoint,
  type WorkflowTaskFailureCursor,
} from "./workflow-failure-watch-checkpoint.ts";
import {
  DEFAULT_WORKFLOW_FAILURE_RPC_TIMEOUT_MS,
  withWorkflowFailureRpcTimeout,
} from "./workflow-failure-watch-timeout.ts";
import {
  inspectRunningBatch,
  MAX_WORKFLOW_TASK_FAILURE_REPORTS,
  type RunningExecutionSlice,
  type WorkflowTaskFailureReporter,
} from "./workflow-task-failure-batch.ts";

const COMPONENT = "temporal-workflow-task-failure-watch";
const VISIBILITY_PAGE_SIZE = 100;
const RUNNING_WORKFLOW_TASK_QUERY = 'ExecutionStatus = "Running"';

// Bound each namespace poll so a large population of long-lived Running
// workflows cannot exhaust the 2-minute activity deadline or flood Errors.
export const MAX_RUNNING_EXECUTIONS_SCANNED = 500;
export const MAX_RUNNING_WORKFLOW_TASK_INSPECTIONS = 100;
const WORKFLOW_TASK_BATCH_SIZE = 25;

export type WorkflowTaskFailureReport =
  Parameters<WorkflowTaskFailureReporter>[0];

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
  readonly nextCursor?: WorkflowTaskFailureCursor;
};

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

/** Forward one bounded Workflow Task failure event to Errors. */
export function reportWorkflowTaskFailureToErrors(
  failure: WorkflowTaskFailureReport,
): void {
  const workflowType = sanitizeToken(failure.workflowType, 80, "unknown");
  const cause = sanitizeToken(failure.cause, 80, "UNKNOWN");
  try {
    withoutActivityTags(() => {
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

function hasReachedInspectionBounds(
  reportedConsumed: number,
  nextInspectedCount: number,
): boolean {
  return (
    reportedConsumed >= MAX_WORKFLOW_TASK_FAILURE_REPORTS ||
    nextInspectedCount >= MAX_RUNNING_WORKFLOW_TASK_INSPECTIONS
  );
}

type PollLoopState = {
  inspectedConsumed: number;
  reportedConsumed: number;
  checkpoint: WorkflowTaskFailureCheckpoint | undefined;
  checkpointBlocked: boolean;
  scanned: number;
  inspected: number;
  reported: number;
  errored: number;
  truncated: boolean;
};

async function flushRunningBatch(input: {
  readonly client: WorkflowVisibilityClient;
  readonly namespace: TemporalNamespace;
  readonly pendingBatch: RunningExecutionSlice[];
  readonly report: WorkflowTaskFailureReporter;
  readonly rpcTimeoutMs: number;
  readonly onCheckpoint:
    | ((checkpoint: WorkflowTaskFailureCheckpoint) => void)
    | undefined;
  readonly state: PollLoopState;
}): Promise<void> {
  if (input.pendingBatch.length === 0) return;
  const outcome = await inspectRunningBatch({
    client: input.client,
    namespace: input.namespace,
    batch: input.pendingBatch.splice(0),
    report: input.report,
    rpcTimeoutMs: input.rpcTimeoutMs,
    checkpointBlocked: input.state.checkpointBlocked,
    checkpoint: input.state.checkpoint,
    inspectedConsumed: input.state.inspectedConsumed,
    reportedConsumed: input.state.reportedConsumed,
    onCheckpoint: input.onCheckpoint,
  });
  input.state.inspected += outcome.inspected;
  input.state.reported += outcome.reported;
  input.state.errored += outcome.errored;
  input.state.truncated ||= outcome.truncated;
  input.state.checkpointBlocked = outcome.checkpointBlocked;
  input.state.checkpoint = outcome.checkpoint;
  input.state.inspectedConsumed += outcome.inspected;
  input.state.reportedConsumed += outcome.reported;
}

async function scanRunningVisibilityPages(input: {
  readonly client: WorkflowVisibilityClient;
  readonly namespace: TemporalNamespace;
  readonly report: WorkflowTaskFailureReporter;
  readonly rpcTimeoutMs: number;
  readonly onCheckpoint:
    | ((checkpoint: WorkflowTaskFailureCheckpoint) => void)
    | undefined;
  readonly state: PollLoopState;
}): Promise<void> {
  const pendingBatch: RunningExecutionSlice[] = [];
  const iterator = input.client.workflow
    .list({
      query: RUNNING_WORKFLOW_TASK_QUERY,
      pageSize: VISIBILITY_PAGE_SIZE,
    })
    [Symbol.asyncIterator]();

  for (;;) {
    const next = await withWorkflowFailureRpcTimeout(
      iterator.next(),
      "visibility-running-list-next",
      input.rpcTimeoutMs,
    );
    if (next.done === true) break;

    const info = next.value;
    if (info.status.name !== "RUNNING") continue;
    if (input.state.scanned >= MAX_RUNNING_EXECUTIONS_SCANNED) {
      input.state.truncated = true;
      break;
    }
    input.state.scanned += 1;

    const execution: RunningExecutionSlice = {
      workflowId: info.workflowId,
      runId: info.runId,
      workflowType: info.type,
      taskQueue: info.taskQueue,
      startTime: info.startTime,
    };
    // Do not filter by `info.historyLength`: PostgreSQL Visibility leaves
    // `historyLength` at protobuf default 0 for open/Running executions.
    if (!isAfterRunningCursor(execution, input.state.checkpoint?.cursor)) {
      continue;
    }
    if (
      hasReachedInspectionBounds(
        input.state.reportedConsumed,
        input.state.inspectedConsumed + pendingBatch.length,
      )
    ) {
      input.state.truncated = true;
      break;
    }

    pendingBatch.push(execution);
    if (pendingBatch.length === WORKFLOW_TASK_BATCH_SIZE) {
      await flushRunningBatch({
        client: input.client,
        namespace: input.namespace,
        pendingBatch,
        report: input.report,
        rpcTimeoutMs: input.rpcTimeoutMs,
        onCheckpoint: input.onCheckpoint,
        state: input.state,
      });
    }
  }

  await flushRunningBatch({
    client: input.client,
    namespace: input.namespace,
    pendingBatch,
    report: input.report,
    rpcTimeoutMs: input.rpcTimeoutMs,
    onCheckpoint: input.onCheckpoint,
    state: input.state,
  });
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
  const state: PollLoopState = {
    inspectedConsumed: options.checkpoint?.inspectedExecutions ?? 0,
    reportedConsumed: options.checkpoint?.reportedFailures ?? 0,
    checkpoint: options.checkpoint,
    checkpointBlocked: false,
    scanned: 0,
    inspected: 0,
    reported: 0,
    errored: 0,
    truncated: false,
  };

  await scanRunningVisibilityPages({
    client,
    namespace,
    report,
    rpcTimeoutMs,
    onCheckpoint: options.onCheckpoint,
    state,
  });

  if (state.errored === state.inspected && state.errored > 0) {
    throw new Error(
      `workflow-task-failure-watch could not inspect history for any of ${String(state.inspected)} running execution(s) (${String(state.errored)} errored); treating as a systematic failure so Temporal retries.`,
    );
  }

  console.warn(
    JSON.stringify({
      level: "info",
      msg: "workflow-task-failure-watch poll complete",
      component: COMPONENT,
      temporalNamespace: namespace,
      scanned: state.scanned,
      inspected: state.inspected,
      reported: state.reported,
      errored: state.errored,
      truncated: state.truncated,
    }),
  );

  const nextCursor = state.truncated ? state.checkpoint?.cursor : undefined;
  return {
    scanned: state.scanned,
    inspected: state.inspected,
    reported: state.reported,
    errored: state.errored,
    truncated: state.truncated,
    ...(nextCursor === undefined ? {} : { nextCursor }),
  };
}
