import { ApplicationFailure, Context } from "@temporalio/activity";

/**
 * Lets Temporal retry an Activity only when its worker was lost. Everything
 * the Activity itself decided (a bad proposal, a failed verification) becomes
 * non-retryable. A worker shutdown surfaces as the SDK's cancellation, which it
 * reports as a retryable `WorkerShutdown` failure, and a dead worker surfaces
 * as a heartbeat timeout; the retry policy covers both.
 */
export async function retryOnlyWhenInterrupted<T>(
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (error: unknown) {
    // Interrupted work can fail with any error, so the cancellation decides.
    Context.current().cancellationSignal.throwIfAborted();
    throw ApplicationFailure.fromError(error, { nonRetryable: true });
  }
}

/**
 * Refuses a retry that starts too late to finish before the Activity's
 * schedule-to-close deadline, before it spends anything.
 */
export function requireTimeForRetry(minimumMs: number): void {
  const { attempt, scheduledTimestampMs, scheduleToCloseTimeoutMs } =
    Context.current().info;
  if (attempt === 1) return;
  const remaining =
    scheduledTimestampMs + scheduleToCloseTimeoutMs - Date.now();
  if (remaining < minimumMs)
    throw ApplicationFailure.nonRetryable(
      "The worker was lost too late to retry within the Activity deadline.",
      "RenovateRetryDeadline",
    );
}
