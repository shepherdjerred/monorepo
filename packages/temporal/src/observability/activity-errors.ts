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
} from "./activity-reports/failure-tags.ts";
import {
  describeSafeCause,
  recordedCause,
} from "./activity-reports/safe-cause.ts";
import { HA_ENTITY_NOT_FOUND_ERROR_TYPE } from "#shared/infra/ha-errors.ts";

const UNBOUNDED_RETRY_REPORT_ATTEMPT = 3;
const EXPECTED_HANDLED_APPLICATION_FAILURE_TYPES: ReadonlySet<string> = new Set(
  [HA_ENTITY_NOT_FOUND_ERROR_TYPE],
);

type ActivityTags = Readonly<Record<string, string | number | undefined>>;
type ActivityInfo = {
  readonly attempt: number;
  readonly activityType: string;
  readonly maximumAttempts?: number | undefined;
  readonly temporalNamespace?: string | undefined;
  readonly workflowType?: string | undefined;
  readonly workflowId?: string | undefined;
  readonly runId?: string | undefined;
  readonly taskQueue?: string | undefined;
};
type ActivityScope = {
  readonly captured: Set<unknown>;
  readonly tags: ActivityTags;
};

const activityScope = new AsyncLocalStorage<ActivityScope | undefined>();
type ReportActivityError = (
  /** The error that failed the Activity, before any wrapper replaced it. */
  error: unknown,
  context: {
    readonly tags: ActivityTags;
    readonly fingerprint: string[];
  },
) => void;

/** Identifies the running Activity on every event it reports. */
export function currentActivityTags(): ActivityTags {
  return activityScope.getStore()?.tags ?? {};
}

/** For an Activity that reports about other Workflows than its own. */
export function withoutActivityTags(report: () => void): void {
  activityScope.run(undefined, report);
}

function tagsOf(info: ActivityInfo): ActivityTags {
  const { maximumAttempts: _policy, ...identity } = info;
  return { operation: info.activityType, ...identity };
}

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
  activityScope.getStore()?.captured.add(error);
}

export function captureActivityException(error: unknown): void {
  markActivityReported(error);
  Sentry.captureException(error);
}

function wasReported(error: unknown): boolean {
  const captured = activityScope.getStore()?.captured;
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

/** Report an exhausted Activity once while preserving retry semantics. */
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
            temporalNamespace: context.info.namespace,
            workflowType: context.info.workflowType,
            workflowId: context.info.workflowExecution?.workflowId,
            runId: context.info.workflowExecution?.runId,
            taskQueue: context.info.taskQueue,
            maximumAttempts: context.info.retryPolicy?.maximumAttempts,
          },
          report,
          () => next(input),
        );
      },
    },
  });
}

function reportFailure(
  info: ActivityInfo,
  failure: unknown,
  report: ReportActivityError,
): void {
  const { original, safe } = recordedCause(failure) ?? {
    original: failure,
    safe: describeSafeCause(failure),
  };
  const failureType =
    failure instanceof ApplicationFailure
      ? (failure.type ?? undefined)
      : undefined;
  report(original, {
    tags: {
      ...tagsOf(info),
      // A wrapper's failure can still add that it is non-retryable.
      reason:
        safe.reason === "unknown"
          ? classifyActivityFailure(failure)
          : safe.reason,
      failureType,
      errorCode: safe.errorCode,
    },
    fingerprint: activityFailureFingerprint(
      info.activityType,
      failureType,
      safe,
    ),
  });
}

export async function reportActivityFailure(
  info: ActivityInfo,
  report: ReportActivityError,
  operation: () => Promise<unknown>,
): Promise<unknown> {
  const scope = { captured: new Set<unknown>(), tags: tagsOf(info) };
  return await activityScope.run(scope, async () => {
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
          reportFailure(info, error, report);
        } catch {
          /* Preserve the Activity failure. */
        }
      }
      throw error;
    }
  });
}

export const activityErrorInterceptor = createActivityErrorInterceptor(
  (error, { tags, fingerprint }) => {
    Sentry.captureException(error, { level: "error", tags, fingerprint });
  },
);
