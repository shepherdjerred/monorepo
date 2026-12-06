import * as Sentry from "@sentry/bun";
import { isTemporalUnavailableError } from "#lib/temporal-startup-connection.ts";
import { log } from "#observability/log.ts";
import { formatError } from "#shared/format-error.ts";
import type { TemporalNamespace } from "#shared/infra/temporal-namespace.ts";
import { retryUntilReady, type RetrySleep } from "#shared/startup-retry.ts";

export type ReconcileSchedulesWhenReadyInput = {
  readonly namespace: TemporalNamespace;
  readonly reconcile: () => Promise<void>;
  readonly sleep?: RetrySleep;
  readonly random?: () => number;
  readonly escalate?: (message: string) => void;
};

/**
 * Reconcile Temporal schedules at gateway startup, waiting out transient
 * server unavailability (`14 UNAVAILABLE`, `4 DEADLINE_EXCEEDED`, or transport
 * errors) with the shared jittered startup backoff instead of crashing the
 * worker pod. Every phase inside `registerSchedules` is idempotent, so
 * re-running it after a transient RPC failure converges cleanly; non-transient
 * errors (such as `7 PERMISSION_DENIED` or invalid schedule definitions) stay
 * fatal and fail immediately.
 */
export async function reconcileSchedulesWhenReady(
  input: ReconcileSchedulesWhenReadyInput,
): Promise<void> {
  const escalate =
    input.escalate ??
    ((message: string) => {
      Sentry.captureMessage(message, "warning");
    });
  await retryUntilReady({
    operation: input.reconcile,
    shouldRetry: isTemporalUnavailableError,
    isClosed: () => false,
    ...(input.sleep === undefined ? {} : { sleep: input.sleep }),
    ...(input.random === undefined ? {} : { random: input.random }),
    onRetry: ({ attempt, delayMs, error }) => {
      log(
        "warning",
        "Temporal unavailable during schedule reconciliation; retrying",
        {
          namespace: input.namespace,
          attempt,
          delayMs,
          error: formatError(error),
        },
      );
    },
    onEscalate: ({ attempt, error }) => {
      escalate(
        `Temporal schedule reconciliation for namespace ${input.namespace} has failed ${String(attempt)} consecutive times at startup (latest error: ${formatError(error)}); still retrying`,
      );
    },
  });
}
