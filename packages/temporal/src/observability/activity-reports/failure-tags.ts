import { ApplicationFailure } from "@temporalio/activity";

const FAILURE_REASONS_BY_CODE: ReadonlyMap<string, string> = new Map([
  ["ETIMEDOUT", "timeout"],
  ["ECONNREFUSED", "connection-refused"],
  ["ConnectionRefused", "connection-refused"],
  ["ECONNRESET", "connection-reset"],
  ["ConnectionClosed", "connection-reset"],
  ["EPIPE", "connection-reset"],
  ["ENOTFOUND", "dns"],
  ["EAI_AGAIN", "dns"],
  ["P2024", "database-timeout"],
  ["P2028", "database-transaction"],
  ["P2034", "database-conflict"],
]);

const FAILURE_REASONS_BY_NAME: ReadonlyMap<string, string> = new Map([
  ["TimeoutError", "timeout"],
  ["TimeoutFailure", "timeout"],
  ["AbortError", "aborted"],
]);

const FAILURE_REASONS_BY_HTTP_STATUS: ReadonlyMap<number, string> = new Map([
  [429, "rate-limited"],
  [502, "upstream-unavailable"],
  [503, "upstream-unavailable"],
  [504, "upstream-unavailable"],
]);

const FAILURE_REASONS: ReadonlySet<string> = new Set([
  ...FAILURE_REASONS_BY_CODE.values(),
  ...FAILURE_REASONS_BY_NAME.values(),
  ...FAILURE_REASONS_BY_HTTP_STATUS.values(),
  "non-retryable",
  "unknown",
]);

/** An error's class name, which is an identifier in this repository's code. */
export const ERROR_CLASS = /^[A-Za-z_$][\w$]{0,79}$/u;
/** A failure type, a Prisma, errno or SQLSTATE code, or an integration kind. */
const ERROR_CODE = /^[A-Za-z0-9][\w-]{0,79}$/u;
/**
 * An `ApplicationFailure.type`: a name this repository chose, optionally with
 * one qualifier such as `DeliveryApi:conflict`. Bounded because it groups
 * issues; anything else is dropped rather than truncated.
 */
const FAILURE_TYPE = /^[A-Za-z]\w{0,63}(?::\w{1,63})?$/u;
const RUN_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const ATTEMPT = /^[1-9]\d{0,9}$/u;
const MAX_ATTEMPT = 2_147_483_647;

function reasonForError(error: Error): string | undefined {
  const code = "code" in error ? error.code : undefined;
  const status =
    "status" in error
      ? error.status
      : "statusCode" in error
        ? error.statusCode
        : undefined;
  return (
    (typeof code === "string"
      ? FAILURE_REASONS_BY_CODE.get(code)
      : undefined) ??
    FAILURE_REASONS_BY_NAME.get(error.name) ??
    (typeof status === "number"
      ? FAILURE_REASONS_BY_HTTP_STATUS.get(status)
      : undefined)
  );
}

export function classifyActivityFailure(error: unknown): string {
  let cause = error;
  for (let depth = 0; depth < 16 && cause instanceof Error; depth++) {
    const reason = reasonForError(cause);
    if (reason !== undefined) return reason;
    cause = cause.cause;
  }
  return error instanceof ApplicationFailure && error.nonRetryable === true
    ? "non-retryable"
    : "unknown";
}

export function sanitizeActivityFailureTags(
  rawTags: Record<string, unknown> | undefined,
): Record<string, string> {
  const { runId, attempt, reason, failureType, errorClass, errorCode } =
    rawTags ?? {};
  const tags: Record<string, string> = {};
  if (typeof runId === "string" && RUN_ID.test(runId)) tags["runId"] = runId;
  if (
    typeof attempt === "string" &&
    ATTEMPT.test(attempt) &&
    Number(attempt) <= MAX_ATTEMPT
  ) {
    tags["attempt"] = attempt;
  }
  if (typeof reason === "string" && FAILURE_REASONS.has(reason)) {
    tags["reason"] = reason;
  }
  if (typeof failureType === "string" && FAILURE_TYPE.test(failureType)) {
    tags["failureType"] = failureType;
  }
  if (typeof errorClass === "string" && ERROR_CLASS.test(errorClass)) {
    tags["errorClass"] = errorClass;
  }
  if (typeof errorCode === "string" && ERROR_CODE.test(errorCode)) {
    tags["errorCode"] = errorCode;
  }
  return tags;
}

/**
 * Errors groups a message event by its level and message, which name only the
 * Activity. Adding the failure type, and the replaced error for a wrapper
 * whose type is always the same, keeps unrelated causes in separate issues.
 * An untyped failure keeps the default grouping.
 */
export function activityFailureFingerprint(
  tags: Readonly<Record<string, string>>,
): string[] | undefined {
  const causes = [
    tags["failureType"],
    tags["errorCode"] ?? tags["errorClass"],
  ].filter((cause) => cause !== undefined);
  return causes.length === 0 ? undefined : ["{{ default }}", ...causes];
}
