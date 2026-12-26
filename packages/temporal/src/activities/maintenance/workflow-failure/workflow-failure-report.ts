import { createHash } from "node:crypto";
import * as Sentry from "@sentry/bun";
import type { WorkflowFailedError } from "@temporalio/client";
import {
  ActivityFailure,
  ApplicationFailure,
  ChildWorkflowFailure,
} from "@temporalio/common";
import { withoutActivityTags } from "#observability/activity-errors.ts";
import type {
  FailedWorkflowExecution,
  WorkflowFailureDetail,
} from "#shared/alerts/workflow-failure-alert.ts";

export type WorkflowFailureReporter = (
  execution: FailedWorkflowExecution,
  error: WorkflowFailedError,
  detail: WorkflowFailureDetail,
) => void;

/**
 * Every poll reads a day of failures again. Errors ignores a repeated event ID,
 * but only while it still keeps the event, so older runs are not sent again.
 */
const REPORT_WINDOW_MS = 60 * 60 * 1000;

/** The run's failure, titled by its Workflow instead of by Temporal's wrapper. */
class WorkflowRunFailure extends Error {
  override readonly name = "WorkflowRunFailure";

  constructor(execution: FailedWorkflowExecution, cause: unknown) {
    const outcome = execution.status === "TIMED_OUT" ? "timed out" : "failed";
    super(`${execution.workflowType} ${outcome}`, { cause });
    // This stack is the watcher's. The Workflow's own is on the cause.
    this.stack = `${this.name}: ${this.message}`;
  }
}

/**
 * The worker already reports an Activity that threw, and a failed child
 * Workflow is a failed run of its own. A timed-out Activity never threw, so
 * nobody else can report it.
 */
export function isReportedElsewhere(cause: unknown): boolean {
  if (cause instanceof ChildWorkflowFailure) return true;
  return (
    cause instanceof ActivityFailure &&
    cause.cause instanceof ApplicationFailure
  );
}

/** Send one event for each failed or timed-out run that nobody else reported. */
export function createWorkflowFailureReporter(
  now: Date,
): WorkflowFailureReporter {
  return (execution, error, detail) => {
    if (
      now.getTime() - execution.closeTime.getTime() > REPORT_WINDOW_MS ||
      isReportedElsewhere(error.cause)
    )
      return;
    const { temporalNamespace, workflowType, workflowId, runId, taskQueue } =
      execution;
    withoutActivityTags(() => {
      Sentry.captureException(new WorkflowRunFailure(execution, error.cause), {
        event_id: createHash("sha256")
          .update(`temporal-workflow-failure\0${temporalNamespace}\0${runId}`)
          .digest("hex")
          .slice(0, 32),
        captureContext: {
          level: "error",
          tags: {
            component: "temporal-failure-watch",
            operation: workflowType,
            temporalNamespace,
            workflowType,
            workflowId,
            runId,
            taskQueue,
            scheduleId: execution.scheduleId,
            failureType: detail.failureType,
            timeout: detail.timeoutClassification,
            notStarted: detail.workerTaskQueueUnavailableReason,
          },
          fingerprint: [
            "temporal-workflow-failure",
            temporalNamespace,
            workflowType,
            detail.failureType,
            detail.timeoutClassification ?? "none",
          ],
        },
      });
    });
  };
}
