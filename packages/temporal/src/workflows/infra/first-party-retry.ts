/**
 * Retry budget for idempotent work against services this repository deploys.
 *
 * A routine pod restart takes about a minute, and calls fail at once while it
 * lasts. Retries wait 5s, 10s, 20s, 30s and 30s between six attempts, so a
 * job survives 95 seconds of refused connections (or its own worker's
 * redeploy, which also spends an attempt).
 *
 * Use it only when:
 * - repeating the Activity after a lost response is harmless; and
 * - the retries end before the Schedule's next tick. Its
 *   `workflowExecutionTimeout` bounds them; add `scheduleToCloseTimeout` when
 *   slow attempts could otherwise reach the next tick. When a job ticks every
 *   minute or two, the next tick is the retry: keep its budget short.
 */
export const FIRST_PARTY_OUTAGE_RETRY = {
  initialInterval: "5 seconds",
  backoffCoefficient: 2,
  maximumInterval: "30 seconds",
  maximumAttempts: 6,
} as const;
