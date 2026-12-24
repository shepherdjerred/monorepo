import type {
  PromotionAttempt,
  PromotionState,
  PromotionTarget,
} from "./model.ts";

/**
 * Give up on confirming an action once the target could post again anyway. An
 * extra bump one full interval later is allowed; a permanently idle target is not.
 */
export function expireUncertainAttempts(
  target: PromotionTarget,
  state: PromotionState,
  now: number,
): PromotionState {
  const wait = (target.minimumIntervalSeconds + state.bufferSeconds) * 1000;
  const expired = (attempt: PromotionAttempt) =>
    attempt.status === "uncertain" &&
    Date.parse(attempt.attemptedAt) + wait <= now;
  if (!state.attempts.some((attempt) => expired(attempt))) return state;
  return {
    ...state,
    blockedReason: null,
    attempts: state.attempts.map((attempt) =>
      expired(attempt)
        ? {
            ...attempt,
            status: "unconfirmed",
            settledAt: new Date(now).toISOString(),
          }
        : attempt,
    ),
  };
}
