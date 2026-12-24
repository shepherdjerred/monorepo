import { promotionFailureSustained } from "./execution-health.ts";
import type { PromotionState } from "./model.ts";

/** Reported while a failing target keeps retrying once a day. */
export function promotionFailureNotice(state: PromotionState): string | null {
  return promotionFailureSustained(state.executionHealth)
    ? `Failing for at least 3 days (${String(state.executionHealth.consecutiveFailures)} attempts); retrying once a day`
    : null;
}

/** Two straight actions without a receipt mean confirmation itself is broken. */
export function promotionUnconfirmedNotice(
  state: PromotionState,
): string | null {
  const recent = state.attempts
    .filter((attempt) => !["no-action", "uncertain"].includes(attempt.status))
    .slice(-2);
  return recent.length === 2 &&
    recent.every((attempt) => attempt.status === "unconfirmed")
    ? "The last two actions could not be confirmed; posting continues at the usual interval"
    : null;
}
