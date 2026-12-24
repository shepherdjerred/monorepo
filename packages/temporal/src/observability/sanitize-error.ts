import type { ErrorEvent, EventHint } from "@sentry/bun";
import { isGrpcServiceError, ServiceError } from "@temporalio/client";
import { DeliveryJobRequestSchema } from "#shared/delivery-job.ts";
import { sanitizeActivityFailureTags } from "./activity-reports/failure-tags.ts";
import {
  ACTIVITY_CAUSE_CONTEXT,
  sanitizeSafeStack,
} from "./activity-reports/safe-cause.ts";

const ACTIVITY_FAILURE_MESSAGE_PATTERN =
  /^Temporal activity failed: [A-Za-z]\w{0,79}$/;
const DELIVERY_JOB_FAILURE_MESSAGE = "Delivery stage Job failed";
const DELIVERY_JOB_COMPONENT = "delivery-stage-job";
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

const SERVICE_ERROR_TAG_PATTERNS = {
  grpcCode: /^\w{1,40}$/u,
  component: /^[\w.-]{1,64}$/u,
  workflowType: /^[\w.-]{1,80}$/u,
} as const satisfies Record<string, RegExp>;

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

function sanitizeDeliveryJobTags(
  rawTags: ErrorEvent["tags"],
): Record<string, string> | undefined {
  if (rawTags === undefined) {
    return undefined;
  }
  const sanitized: Record<string, string> = {};
  if (rawTags["component"] === DELIVERY_JOB_COMPONENT) {
    sanitized["component"] = DELIVERY_JOB_COMPONENT;
  }
  const parsedRecipe = DeliveryJobRequestSchema.shape.recipe.safeParse(
    rawTags["recipe"],
  );
  if (parsedRecipe.success) {
    sanitized["recipe"] = parsedRecipe.data;
  }
  return Object.keys(sanitized).length > 0 ? sanitized : undefined;
}

function isServiceErrorEvent(event: ErrorEvent): boolean {
  return (
    event.exception?.values?.some(
      (exception) => exception.type === "ServiceError",
    ) === true
  );
}

function extractServiceErrorGrpcCode(hint?: EventHint): string | undefined {
  const original = hint?.originalException;
  if (original instanceof ServiceError && isGrpcServiceError(original.cause)) {
    return String(original.cause.code);
  }
  return undefined;
}

function sanitizeServiceErrorTags(
  rawTags: ErrorEvent["tags"],
  hint?: EventHint,
): Record<string, string> | undefined {
  const sanitized: Record<string, string> = {};
  if (rawTags !== undefined) {
    for (const [key, pattern] of Object.entries(SERVICE_ERROR_TAG_PATTERNS)) {
      const rawValue = rawTags[key];
      if (typeof rawValue !== "string") {
        continue;
      }
      const cleaned = stripControlChars(rawValue);
      if (pattern.test(cleaned)) {
        sanitized[key] = cleaned;
      }
    }
  }
  if (sanitized["grpcCode"] === undefined) {
    const extracted = extractServiceErrorGrpcCode(hint);
    if (
      extracted !== undefined &&
      SERVICE_ERROR_TAG_PATTERNS.grpcCode.test(extracted)
    ) {
      sanitized["grpcCode"] = extracted;
    }
  }
  return Object.keys(sanitized).length > 0 ? sanitized : undefined;
}

function sanitizeWorkerMessageAndTags(
  event: ErrorEvent,
  hint?: EventHint,
): void {
  const message = event.message;
  let tags: Record<string, string> | undefined;
  if (message !== undefined) {
    if (WORKFLOW_TASK_FAILURE_MESSAGE_PATTERN.test(message)) {
      tags = sanitizeWorkflowTaskTags(event.tags);
    } else if (ACTIVITY_FAILURE_MESSAGE_PATTERN.test(message)) {
      tags = sanitizeActivityFailureTags(event.tags);
    } else if (message === DELIVERY_JOB_FAILURE_MESSAGE) {
      tags = sanitizeDeliveryJobTags(event.tags);
    } else {
      event.message = "Error details redacted";
      if (isServiceErrorEvent(event)) {
        tags = sanitizeServiceErrorTags(event.tags, hint);
      }
    }
  } else if (isServiceErrorEvent(event)) {
    tags = sanitizeServiceErrorTags(event.tags, hint);
  }
  if (tags !== undefined && Object.keys(tags).length > 0) {
    event.tags = tags;
  } else {
    delete event.tags;
  }
}

/** Only an Activity report keeps a context: the code locations of its cause. */
function sanitizeActivityCause(event: ErrorEvent): ErrorEvent["contexts"] {
  if (
    event.message === undefined ||
    !ACTIVITY_FAILURE_MESSAGE_PATTERN.test(event.message)
  )
    return undefined;
  const stack = sanitizeSafeStack(
    event.contexts?.[ACTIVITY_CAUSE_CONTEXT]?.["stack"],
  );
  return stack.length === 0
    ? undefined
    : { [ACTIVITY_CAUSE_CONTEXT]: { stack } };
}

/** No request data, provider responses or exception messages leave the worker. */
export function sanitizeWorkerError(
  event: ErrorEvent,
  hint?: EventHint,
): ErrorEvent {
  delete event.request;
  delete event.user;
  delete event.extra;
  const contexts = sanitizeActivityCause(event);
  delete event.contexts;
  if (contexts !== undefined) event.contexts = contexts;
  delete event.breadcrumbs;
  delete event.logentry;
  delete event.server_name;
  delete event.transaction;
  sanitizeWorkerMessageAndTags(event, hint);
  for (const exception of event.exception?.values ?? []) {
    exception.value = "Error details redacted";
    for (const frame of exception.stacktrace?.frames ?? []) delete frame.vars;
  }
  return event;
}
