import * as Sentry from "@sentry/bun";
import { AsyncLocalStorage } from "node:async_hooks";
import {
  ApplicationFailure,
  CancelledFailure,
  CompleteAsyncError,
} from "@temporalio/activity";
import type { ActivityInterceptorsFactory } from "@temporalio/worker";

const activityCapture = new AsyncLocalStorage<Set<unknown>>();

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

/** Report one bounded, payload-free event per execution, preserving Temporal's failure semantics. */
export function createActivityErrorInterceptor(
  report: (message: string) => void,
): ActivityInterceptorsFactory {
  return (context) => ({
    inbound: {
      async execute(input, next) {
        return await reportActivityFailure(
          {
            ...context.info,
            maximumAttempts: context.info.retryPolicy?.maximumAttempts,
          },
          report,
          () => next(input),
        );
      },
    },
  });
}

export async function reportActivityFailure(
  info: {
    attempt: number;
    activityType: string;
    maximumAttempts?: number | undefined;
  },
  report: (message: string) => void,
  operation: () => Promise<unknown>,
): Promise<unknown> {
  return await activityCapture.run(new Set<unknown>(), async () => {
    try {
      return await operation();
    } catch (error: unknown) {
      if (
        !wasReported(error) &&
        (info.attempt === 1 ||
          (info.maximumAttempts !== undefined &&
            info.maximumAttempts > 0 &&
            info.attempt >= info.maximumAttempts) ||
          (error instanceof ApplicationFailure &&
            error.nonRetryable === true)) &&
        !(error instanceof CancelledFailure) &&
        !(error instanceof CompleteAsyncError)
      ) {
        try {
          report(`Temporal activity failed: ${info.activityType}`);
        } catch {
          /* Preserve the Activity failure. */
        }
      }
      throw error;
    }
  });
}

export const activityErrorInterceptor = createActivityErrorInterceptor(
  (message) => {
    Sentry.captureMessage(message, "error");
  },
);
