import {
  WorkflowNotFoundError,
  type WorkflowExecutionStatusName,
} from "@temporalio/client";
import type { temporal } from "@temporalio/proto";

export type ScheduleExecutionResult = {
  status: WorkflowExecutionStatusName | "MISSING";
  closedAt?: string;
};

const MAX_HISTORICAL_RUNS = 8;

type ScheduleRunDescription = {
  runId: string;
  raw: { workflowExecutionInfo?: { firstRunId?: string | null } | null };
  status: { name: WorkflowExecutionStatusName };
  closeTime?: Date;
};

function summarizeRun(description: ScheduleRunDescription) {
  return {
    status: description.status.name,
    ...(description.closeTime === undefined
      ? {}
      : { closedAt: description.closeTime.toISOString() }),
  };
}

function nextScheduledRun(close: temporal.api.history.v1.IHistoryEvent) {
  return (
    close.workflowExecutionContinuedAsNewEventAttributes?.newExecutionRunId ??
    close.workflowExecutionFailedEventAttributes?.newExecutionRunId ??
    close.workflowExecutionTimedOutEventAttributes?.newExecutionRunId ??
    close.workflowExecutionCompletedEventAttributes?.newExecutionRunId
  );
}

export async function readScheduledExecution(
  workflowId: string,
  firstExecutionRunId: string,
  describe: (runId?: string) => Promise<ScheduleRunDescription>,
  closeEvent: (
    runId: string,
  ) => Promise<temporal.api.history.v1.IHistoryEvent | undefined>,
): Promise<ScheduleExecutionResult> {
  try {
    const belongsToAction = (description: ScheduleRunDescription) =>
      description.runId === firstExecutionRunId ||
      description.raw.workflowExecutionInfo?.firstRunId === firstExecutionRunId;
    const latest = await describe();
    if (belongsToAction(latest)) return summarizeRun(latest);

    // A reused workflow ID points to a different action. Follow only explicit
    // retry and Continue-As-New links starting from the scheduled run.
    const visited = new Set<string>();
    let runId = firstExecutionRunId;
    while (visited.size < MAX_HISTORICAL_RUNS) {
      if (visited.has(runId)) {
        throw new Error(
          `Temporal schedule execution ${workflowId} contains a run chain cycle`,
        );
      }
      visited.add(runId);
      const description = await describe(runId);
      if (description.runId !== runId || !belongsToAction(description))
        return { status: "UNKNOWN" };
      if (description.status.name === "RUNNING")
        return summarizeRun(description);

      const close = await closeEvent(runId);
      if (close === undefined) return { status: "UNKNOWN" };
      const nextRunId = nextScheduledRun(close);
      if (nextRunId == null || nextRunId === "")
        return summarizeRun(description);
      runId = nextRunId;
    }
    return { status: "UNKNOWN" };
  } catch (error: unknown) {
    if (error instanceof WorkflowNotFoundError) return { status: "MISSING" };
    throw error;
  }
}
