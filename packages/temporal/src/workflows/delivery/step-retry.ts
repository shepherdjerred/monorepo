import {
  ActivityFailure,
  ApplicationFailure,
  patched,
  sleep,
} from "@temporalio/workflow";
import { DELIVERY_EXECUTOR_REPLACED } from "#shared/delivery-executor.ts";

const RETRY_WAITS = ["30 seconds", "2 minutes", "5 minutes"] as const;

/**
 * Failures a later attempt cannot fix, though the Activity did not mark them
 * so: a Job that reached Failed stays failed, and replacements have their own
 * bound (D8).
 */
const TERMINAL_TYPES = new Set([
  "DeliveryJobFailedError",
  DELIVERY_EXECUTOR_REPLACED,
]);

/** Not a timeout or cancellation: there the Activity may still be writing. */
function transient(error: unknown): boolean {
  if (!(error instanceof ActivityFailure)) return false;
  const { cause } = error;
  return (
    cause instanceof ApplicationFailure &&
    cause.nonRetryable !== true &&
    !TERMINAL_TYPES.has(cause.type ?? "")
  );
}

/**
 * Runs a step that resumes safely again after a transient failure, a bounded
 * number of times, so a passing fault does not end the release.
 */
export async function retryTransientStep<T>(
  run: () => Promise<T>,
  renewLease: () => Promise<void>,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      const wait = RETRY_WAITS[attempt];
      if (
        wait === undefined ||
        !transient(error) ||
        !patched("delivery-step-retry-v1")
      )
        throw error;
      await sleep(wait);
      await renewLease();
    }
  }
}
