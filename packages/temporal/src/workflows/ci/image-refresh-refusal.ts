import {
  ActivityFailure,
  ApplicationFailure,
  ChildWorkflowFailure,
  isCancellation,
  patched,
} from "@temporalio/workflow";

/** Four hours at ten-minute intervals, matching the wait for a source. */
const MAX_DELIVERY_WAITS = 24;

/** Whether Delivery refused an Activity's request with this exact code. */
export function refusedAs(
  error: unknown,
  code: "SOURCE_SUPERSEDED" | "POLICY_MISMATCH" | "PAUSED",
): boolean {
  return (
    error instanceof ActivityFailure &&
    error.cause instanceof ApplicationFailure &&
    error.cause.type === `DeliveryApi:${code}`
  );
}

/** Delivery has not rolled out the selected source's image policy yet. */
export function mayAwaitPolicy(error: unknown, waits: number): boolean {
  return refusedAs(error, "POLICY_MISMATCH") && waits < MAX_DELIVERY_WAITS;
}

/** Runs recorded before this wait existed failed here, and must replay so. */
export function mayRepeatPaused(error: unknown, retries: number): boolean {
  return (
    refusedAs(error, "PAUSED") &&
    retries < MAX_DELIVERY_WAITS &&
    patched("image-refresh-paused-wait-v1")
  );
}

const MAX_CONSECUTIVE_FAILURES = 5;

/**
 * One service's failure, such as a rollout or a dependency that was briefly
 * away, must not end the whole fleet. Several in a row are an outage, which
 * must. Runs recorded before this existed failed here, and must replay so.
 */
export function mayOutliveFailure(error: unknown, consecutive: number) {
  return (
    error instanceof ChildWorkflowFailure &&
    !isCancellation(error) &&
    consecutive < MAX_CONSECUTIVE_FAILURES &&
    patched("image-refresh-service-failure-v1")
  );
}

const MAX_RETRY_PASSES = 6;

/**
 * While main is busy, deployments supersede a large share of refreshes, so one
 * retry pass is not enough. Each limit replays the runs recorded under it.
 */
export function mayRetryBlocked(pass: number): boolean {
  if (pass === 1) return patched("image-refresh-blocked-retry-v1");
  return pass <= MAX_RETRY_PASSES && patched("image-refresh-blocked-passes-v1");
}
