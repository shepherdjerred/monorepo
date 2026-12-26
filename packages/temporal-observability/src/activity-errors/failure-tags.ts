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

/** An error's class name, which is an identifier in this repository's code. */
export const ERROR_CLASS = /^[A-Za-z_$][\w$]{0,79}$/u;
/**
 * An `ApplicationFailure.type`: a name this repository chose, optionally with
 * one qualifier such as `DeliveryApi:conflict`. Bounded because it groups
 * issues; anything else counts as untyped.
 */
const FAILURE_TYPE = /^[A-Za-z]\w{0,63}(?::\w{1,63})?$/u;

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

/**
 * Group by the Activity and the kind of failure. Grouping by stack would open a
 * new issue after every refactor, and grouping by message would open one for
 * every ID in it. `failureType` separates failures with the same class.
 */
export function activityFailureFingerprint(
  activityType: string,
  failureType: string | undefined,
  cause: { readonly errorClass: string; readonly errorCode?: string },
): string[] {
  return [
    "temporal-activity-failure",
    activityType,
    failureType !== undefined && FAILURE_TYPE.test(failureType)
      ? failureType
      : "untyped",
    cause.errorCode ?? cause.errorClass,
  ];
}
