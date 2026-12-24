import {
  ActivityFailure,
  ApplicationFailure,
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
