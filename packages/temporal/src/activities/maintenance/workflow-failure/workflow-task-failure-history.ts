import { temporal } from "@temporalio/proto";
import {
  eventRecord,
  eventType,
  eventTypeName,
  historyEvents,
} from "./workflow-failure-history.ts";

// Benign Temporal protocol retries that are normal workflow execution flow
// rather than failing workflow tasks.
const BENIGN_WORKFLOW_TASK_FAILED_CAUSES: ReadonlySet<string> = new Set([
  "WORKFLOW_TASK_FAILED_CAUSE_UNHANDLED_COMMAND",
  "WORKFLOW_TASK_FAILED_CAUSE_UNHANDLED_UPDATE",
  "WORKFLOW_TASK_FAILED_CAUSE_RESET_STICKY_TASK_QUEUE",
]);

function normalizeUpperSnake(value: string): string {
  return value
    .toUpperCase()
    .replaceAll(/[^A-Z0-9]+/g, "_")
    .replaceAll(/^_+|_+$/g, "");
}

function normalizeWorkflowTaskFailedCause(rawCause: unknown): string {
  if (typeof rawCause === "number") {
    const name = temporal.api.enums.v1.WorkflowTaskFailedCause[rawCause];
    return name ?? "WORKFLOW_TASK_FAILED_CAUSE_UNKNOWN";
  }
  if (typeof rawCause === "string") {
    const normalized = normalizeUpperSnake(rawCause);
    if (normalized === "") return "WORKFLOW_TASK_FAILED_CAUSE_UNSPECIFIED";
    return normalized.startsWith("WORKFLOW_TASK_FAILED_CAUSE_")
      ? normalized.slice(0, 80)
      : `WORKFLOW_TASK_FAILED_CAUSE_${normalized}`.slice(0, 80);
  }
  return "WORKFLOW_TASK_FAILED_CAUSE_UNSPECIFIED";
}

function normalizeWorkflowTaskTimeoutCause(
  rawTimeoutType: unknown,
): string | undefined {
  let normalized: string | undefined;
  if (typeof rawTimeoutType === "number") {
    normalized = temporal.api.enums.v1.TimeoutType[rawTimeoutType];
  } else if (typeof rawTimeoutType === "string") {
    normalized = normalizeUpperSnake(rawTimeoutType);
  }
  // Sticky-queue ScheduleToStart timeouts occur on routine worker restarts and
  // immediately fall back to the non-sticky queue.
  if (normalized?.includes("SCHEDULE_TO_START") === true) {
    return undefined;
  }
  if (
    normalized === undefined ||
    normalized === "" ||
    normalized === "TIMEOUT_TYPE_UNSPECIFIED" ||
    normalized === "UNSPECIFIED"
  ) {
    return "WORKFLOW_TASK_TIMED_OUT";
  }
  const suffix = normalized.startsWith("TIMEOUT_TYPE_")
    ? normalized.slice("TIMEOUT_TYPE_".length)
    : normalized;
  return `WORKFLOW_TASK_TIMED_OUT_${suffix}`.slice(0, 80);
}

function extractFailedCause(event: unknown): string | undefined {
  const record = eventRecord(event);
  const attributes = eventRecord(
    record?.["workflowTaskFailedEventAttributes"] ??
      record?.["workflow_task_failed_event_attributes"],
  );
  const cause = normalizeWorkflowTaskFailedCause(attributes?.["cause"]);
  return BENIGN_WORKFLOW_TASK_FAILED_CAUSES.has(cause) ? undefined : cause;
}

function extractTimedOutCause(event: unknown): string | undefined {
  const record = eventRecord(event);
  const attributes = eventRecord(
    record?.["workflowTaskTimedOutEventAttributes"] ??
      record?.["workflow_task_timed_out_event_attributes"],
  );
  return normalizeWorkflowTaskTimeoutCause(
    attributes?.["timeoutType"] ?? attributes?.["timeout_type"],
  );
}

/**
 * Inspects a workflow execution's history and returns the latest unrecovered
 * non-benign Workflow Task failure cause, or `undefined` when none is
 * currently failing.
 */
export function extractWorkflowTaskFailureFromHistory(
  history: unknown,
): string | undefined {
  let latestCause: string | undefined;
  for (const event of historyEvents(history)) {
    const name = eventTypeName(eventType(event));
    if (name === undefined) continue;
    switch (name) {
      case "EVENT_TYPE_WORKFLOW_TASK_COMPLETED": {
        latestCause = undefined;
        break;
      }
      case "EVENT_TYPE_WORKFLOW_TASK_FAILED": {
        latestCause = extractFailedCause(event) ?? latestCause;
        break;
      }
      case "EVENT_TYPE_WORKFLOW_TASK_TIMED_OUT": {
        latestCause = extractTimedOutCause(event) ?? latestCause;
        break;
      }
      default: {
        break;
      }
    }
  }
  return latestCause;
}
