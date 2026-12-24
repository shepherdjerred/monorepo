import { promotionAttemptAt } from "#shared/promotion/attempt-time.ts";
import { randomInt } from "node:crypto";
import {
  nextPromotionEligibleAt,
  type PromotionState,
  type PromotionTarget,
} from "#shared/promotion/model.ts";
import type { PromotionTaskResult } from "#activities/promotion/publication/task-contract.ts";

const UNDATED_COOLDOWN =
  "The site reported a cooldown without an end date; retrying after the usual interval";

export function verifiedOccurrence(
  current: PromotionState,
  started: PromotionState,
  occurrenceId: string,
  reconcile: boolean,
): boolean {
  return current.attempts.some(
    (attempt) =>
      attempt.status === "verified" &&
      (attempt.occurrenceId === occurrenceId ||
        (reconcile &&
          started.attempts.some(
            (old) =>
              old.occurrenceId === attempt.occurrenceId &&
              old.status === "uncertain",
          ))),
  );
}

export function scheduleAfterReceipt(
  target: PromotionTarget,
  state: PromotionState,
  verified: boolean,
): PromotionState {
  if (!verified) return state;
  const next = { ...state, bufferSeconds: randomInt(900, 1801) };
  return {
    ...next,
    nextEligibleAt:
      next.preflight === null
        ? new Date(
            Math.max(
              next.nextEligibleAt === null
                ? 0
                : Date.parse(next.nextEligibleAt),
              ...next.attempts
                .filter((item) => item.status !== "no-action")
                .map(
                  (item) =>
                    promotionAttemptAt(item) +
                    (target.minimumIntervalSeconds + next.bufferSeconds) * 1000,
                ),
            ),
          ).toISOString()
        : nextPromotionEligibleAt(target, next, Date.now()),
  };
}

export function executionBlocker(
  state: PromotionState,
  result: PromotionTaskResult,
  verified: boolean,
  uncertain: boolean,
): string | null {
  if (uncertain)
    return "Submission outcome uncertain; reconcile the remote result";
  if (!verified && result.status === "verified")
    return "Agent claimed publication without a verified browser receipt";
  if (result.status === "blocked") return result.summary;
  return !verified &&
    result.status === "deferred" &&
    result.nativeCooldownObserved !== true &&
    (state.nextEligibleAt === null ||
      Date.parse(state.nextEligibleAt) <= Date.now())
    ? UNDATED_COOLDOWN
    : null;
}

/** A cooldown with no usable end date waits one normal interval, then retries. */
export function eligibleAfterBlocker(
  target: PromotionTarget,
  state: PromotionState,
  blocker: string | null,
): string | null {
  return blocker === UNDATED_COOLDOWN
    ? new Date(
        Date.now() +
          (target.minimumIntervalSeconds + state.bufferSeconds) * 1000,
      ).toISOString()
    : state.nextEligibleAt;
}
