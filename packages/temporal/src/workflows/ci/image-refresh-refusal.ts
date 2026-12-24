import { ActivityFailure, ApplicationFailure } from "@temporalio/workflow";

/** Four hours at ten-minute intervals, matching the wait for a source. */
export const MAX_DELIVERY_WAITS = 24;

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
