import type { TemporalNamespace } from "#shared/infra/temporal-namespace.ts";
import type { WorkflowVisibilityClient } from "#shared/infra/workflow-visibility-client.ts";
import { extractWorkflowTaskFailureFromHistory } from "./workflow-task-failure-history.ts";
import {
  workflowExecutionKey,
  type WorkflowTaskFailureCheckpoint,
} from "./workflow-failure-watch-checkpoint.ts";
import { withWorkflowFailureRpcTimeout } from "./workflow-failure-watch-timeout.ts";

const COMPONENT = "temporal-workflow-task-failure-watch";
export const MAX_WORKFLOW_TASK_FAILURE_REPORTS = 100;
const WORKFLOW_TASK_INSPECTION_CONCURRENCY = 16;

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

export type RunningExecutionSlice = {
  readonly workflowId: string;
  readonly runId: string;
  readonly workflowType: string;
  readonly taskQueue: string;
  readonly startTime: Date;
};

type InspectBatchOutcome = {
  readonly inspected: number;
  readonly reported: number;
  readonly errored: number;
  readonly truncated: boolean;
  readonly checkpointBlocked: boolean;
  readonly checkpoint: WorkflowTaskFailureCheckpoint | undefined;
};

function logBatchWarning(
  namespace: TemporalNamespace,
  execution: RunningExecutionSlice,
  error: string,
): void {
  console.warn(
    JSON.stringify({
      level: "warning",
      msg: "failed to inspect running workflow history for workflow task failures; skipping",
      component: COMPONENT,
      temporalNamespace: namespace,
      workflowId: execution.workflowId,
      runId: execution.runId,
      workflowType: execution.workflowType,
      error,
    }),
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
  if (lastExecution === undefined) {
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
  input.onCheckpoint?.(nextCheckpoint);
  return { checkpointBlocked: false, checkpoint: nextCheckpoint };
}

export async function inspectRunningBatch(input: {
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
          logBatchWarning(input.namespace, execution, message);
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
      if (outcome.cause === undefined) continue;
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
