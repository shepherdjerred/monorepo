import { Context, type Info } from "@temporalio/activity";

export function workflowExecutionContext(info: Info): Record<string, string> {
  const execution = info.workflowExecution;

  if (execution === undefined) {
    return {};
  }

  return {
    workflowId: execution.workflowId,
    runId: execution.runId,
  };
}

export function activityCancellationSignalOrUndefined():
  | AbortSignal
  | undefined {
  try {
    return Context.current().cancellationSignal;
  } catch {
    return undefined;
  }
}

export function startToCloseTimeoutMsOrUndefined(): number | undefined {
  try {
    return Context.current().info.startToCloseTimeoutMs;
  } catch {
    return undefined;
  }
}

export function isActivityRetry(): boolean {
  try {
    return Context.current().info.attempt > 1;
  } catch {
    return false;
  }
}

export function workflowRunIdOrUndefined(): string | undefined {
  try {
    return Context.current().info.workflowExecution?.runId;
  } catch {
    return undefined;
  }
}
