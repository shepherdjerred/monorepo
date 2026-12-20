import type { ErrorEvent } from "@sentry/bun";
import { sanitizeActivityFailureTags } from "./activity-reports/failure-tags.ts";

const ACTIVITY_FAILURE_MESSAGE_PATTERN =
  /^Temporal activity failed: [A-Za-z]\w{0,79}$/;
const DELIVERY_JOB_FAILURE_MESSAGE = "Delivery stage Job failed";
const WORKFLOW_TASK_FAILURE_MESSAGE_PATTERN =
  /^Temporal workflow task failed: [\w.-]{1,80} \([A-Z0-9_]{1,80}\)$/;

const WORKFLOW_TASK_TAG_LIMITS = {
  temporalNamespace: 16,
  workflowType: 80,
  taskQueue: 120,
  workflowId: 255,
  runId: 80,
  cause: 80,
} as const satisfies Record<string, number>;

function stripControlChars(value: string): string {
  let result = "";
  for (const char of value) {
    const code = char.codePointAt(0);
    if (code !== undefined && code !== 0x7f && code >= 0x20) {
      result += char;
    }
  }
  return result.trim();
}

function sanitizeWorkflowTaskTags(
  rawTags: ErrorEvent["tags"],
): Record<string, string> | undefined {
  if (rawTags === undefined) {
    return undefined;
  }
  const sanitized: Record<string, string> = {};
  for (const [key, maxLength] of Object.entries(WORKFLOW_TASK_TAG_LIMITS)) {
    const rawValue = rawTags[key];
    if (typeof rawValue !== "string") {
      continue;
    }
    const cleaned = stripControlChars(rawValue);
    if (cleaned.length > 0) {
      sanitized[key] = cleaned.slice(0, maxLength);
    }
  }
  return Object.keys(sanitized).length > 0 ? sanitized : undefined;
}

function sanitizeWorkerMessageAndTags(event: ErrorEvent): void {
  const message = event.message;
  let tags: Record<string, string> | undefined;
  if (message !== undefined) {
    if (WORKFLOW_TASK_FAILURE_MESSAGE_PATTERN.test(message)) {
      tags = sanitizeWorkflowTaskTags(event.tags);
    } else if (ACTIVITY_FAILURE_MESSAGE_PATTERN.test(message)) {
      tags = sanitizeActivityFailureTags(event.tags);
    } else if (message !== DELIVERY_JOB_FAILURE_MESSAGE) {
      event.message = "Error details redacted";
    }
  }
  if (tags !== undefined && Object.keys(tags).length > 0) {
    event.tags = tags;
  } else {
    delete event.tags;
  }
}

/** No request data, provider responses or exception messages leave the worker. */
export function sanitizeWorkerError(event: ErrorEvent): ErrorEvent {
  delete event.request;
  delete event.user;
  delete event.extra;
  delete event.contexts;
  delete event.breadcrumbs;
  delete event.logentry;
  delete event.server_name;
  delete event.transaction;
  sanitizeWorkerMessageAndTags(event);
  for (const exception of event.exception?.values ?? []) {
    exception.value = "Error details redacted";
    for (const frame of exception.stacktrace?.frames ?? []) delete frame.vars;
  }
  return event;
}
