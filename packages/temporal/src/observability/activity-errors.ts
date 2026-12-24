import * as Sentry from "@sentry/bun";
import { AsyncLocalStorage } from "node:async_hooks";
import {
  ApplicationFailure,
  CancelledFailure,
  CompleteAsyncError,
} from "@temporalio/activity";
import type { ActivityInterceptorsFactory } from "@temporalio/worker";
import {
  activityFailureFingerprint,
  classifyActivityFailure,
  sanitizeActivityFailureTags,
} from "./activity-reports/failure-tags.ts";
import {
  ACTIVITY_CAUSE_CONTEXT,
  recordedSafeCause,
  type SafeCause,
} from "./activity-reports/safe-cause.ts";
import { HA_ENTITY_NOT_FOUND_ERROR_TYPE } from "#shared/infra/ha-errors.ts";

const UNBOUNDED_RETRY_REPORT_ATTEMPT = 3;
const EXPECTED_HANDLED_APPLICATION_FAILURE_TYPES: ReadonlySet<string> = new Set(
  [HA_ENTITY_NOT_FOUND_ERROR_TYPE],
);

const activityCapture = new AsyncLocalStorage<Set<unknown>>();
type ReportActivityError = (
  message: string,
  tags: Record<string, string>,
  /** Code locations of an error a sanitizing wrapper replaced. */
  stack?: readonly string[],
) => void;

function isExpectedHandledFailure(error: unknown): boolean {
  return (
    error instanceof ApplicationFailure &&
    error.type !== null &&
    error.type !== undefined &&
    EXPECTED_HANDLED_APPLICATION_FAILURE_TYPES.has(error.type)
  );
}

function shouldReportAttempt(
  info: { attempt: number; maximumAttempts?: number | undefined },
  error: unknown,
): boolean {
  if (error instanceof ApplicationFailure && error.nonRetryable === true) {
    return true;
  }
  if (info.maximumAttempts !== undefined && info.maximumAttempts > 0) {
    return info.attempt >= info.maximumAttempts;
  }
  return info.attempt === UNBOUNDED_RETRY_REPORT_ATTEMPT;
}

export function markActivityReported(error: unknown): void {
  activityCapture.getStore()?.add(error);
}

export function captureActivityException(error: unknown): void {
  markActivityReported(error);
  Sentry.captureException(error);
}

function wasReported(error: unknown): boolean {
  const captured = activityCapture.getStore();
  const visited = new Set<unknown>();
  let current = error;
  for (let depth = 0; depth < 16 && !visited.has(current); depth++) {
    if (captured?.has(current) === true) return true;
    visited.add(current);
    if (!(current instanceof Error)) return false;
    current = current.cause;
  }
  return false;
}

/** Report bounded, payload-free Activity failures while preserving retry semantics. */
export function createActivityErrorInterceptor(
  report: ReportActivityError,
): ActivityInterceptorsFactory {
  return (context) => ({
    inbound: {
      async execute(input, next) {
        return await reportActivityFailure(
          {
            activityType: context.info.activityType,
            attempt: context.info.attempt,
            runId: context.info.workflowExecution?.runId,
            maximumAttempts: context.info.retryPolicy?.maximumAttempts,
          },
          report,
          () => next(input),
        );
      },
    },
  });
}

function failureTags(
  info: { attempt: number; runId?: string | undefined },
  error: unknown,
  cause: SafeCause | undefined,
): Record<string, string> {
  const reason = cause?.reason ?? "unknown";
  return sanitizeActivityFailureTags({
    runId: info.runId,
    attempt: String(info.attempt),
    // A wrapper's failure can still add that it is non-retryable.
    reason: reason === "unknown" ? classifyActivityFailure(error) : reason,
    failureType: error instanceof ApplicationFailure ? error.type : undefined,
    errorClass: cause?.errorClass,
    errorCode: cause?.errorCode,
  });
}

export async function reportActivityFailure(
  info: {
    attempt: number;
    activityType: string;
    runId?: string | undefined;
    maximumAttempts?: number | undefined;
  },
  report: ReportActivityError,
  operation: () => Promise<unknown>,
): Promise<unknown> {
  return await activityCapture.run(new Set<unknown>(), async () => {
    try {
      return await operation();
    } catch (error: unknown) {
      if (
        !wasReported(error) &&
        !isExpectedHandledFailure(error) &&
        shouldReportAttempt(info, error) &&
        !(error instanceof CancelledFailure) &&
        !(error instanceof CompleteAsyncError)
      ) {
        try {
          const cause = recordedSafeCause(error);
          report(
            `Temporal activity failed: ${info.activityType}`,
            failureTags(info, error, cause),
            ...(cause === undefined ? [] : [cause.stack]),
          );
        } catch {
          /* Preserve the Activity failure. */
        }
      }
      throw error;
    }
  });
}

export const activityErrorInterceptor = createActivityErrorInterceptor(
  (message, tags, stack = []) => {
    // The stack is a context, not an exception: Errors would group by its
    // frames, and any refactor would then open new issues.
    const fingerprint = activityFailureFingerprint(tags);
    Sentry.captureMessage(message, {
      level: "error",
      tags,
      ...(fingerprint === undefined ? {} : { fingerprint }),
      ...(stack.length === 0
        ? {}
        : { contexts: { [ACTIVITY_CAUSE_CONTEXT]: { stack: [...stack] } } }),
    });
  },
);
