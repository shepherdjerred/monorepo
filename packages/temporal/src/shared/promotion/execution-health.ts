import { z } from "zod/v4";
import {
  PromotionSignInReasonSchema,
  type PromotionSignInReason,
} from "./sign-in.ts";

export const PROMOTION_TIMEZONE = "America/Los_Angeles";

export const PromotionExecutionHealthSchema = z.object({
  consecutiveFailures: z.number().int().nonnegative(),
  lastOccurrenceId: z.string().nullable(),
  // Older state contains the failure count without dates. It cannot prove a stop.
  failedDays: z.array(z.iso.date()).max(3).optional(),
  lastFailureAt: z.iso.datetime().optional(),
  // Set while the latest failure needs a person to sign in.
  signInReason: PromotionSignInReasonSchema.optional(),
});
export type PromotionExecutionHealth = z.infer<
  typeof PromotionExecutionHealthSchema
>;

export const initialPromotionExecutionHealth: PromotionExecutionHealth = {
  consecutiveFailures: 0,
  lastOccurrenceId: null,
};

const pacificDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: PROMOTION_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Failing on three straight Pacific days needs attention, but never stops retries. */
export function promotionFailureSustained(health: PromotionExecutionHealth) {
  return health.consecutiveFailures >= 3 && health.failedDays?.length === 3;
}

export function promotionFailureHistory(health: PromotionExecutionHealth) {
  if (health.consecutiveFailures === 0) return null;
  const dates = (health.failedDays ?? []).join(", ");
  return `${String(health.consecutiveFailures)} consecutive failures. Pacific failure dates ${dates === "" ? "not recorded" : dates}.`;
}

/** Callers settle occurrences in owner order. A success may correct a failure. */
export function recordPromotionExecutionOutcome(
  health: PromotionExecutionHealth,
  result: {
    occurrenceId: string;
    outcome: "success" | "failure" | "skip";
    at: string;
    signInReason?: PromotionSignInReason;
  },
): PromotionExecutionHealth {
  const { occurrenceId, outcome, at } = result;
  if (outcome === "skip") return health;
  if (
    occurrenceId === health.lastOccurrenceId &&
    (outcome === "failure" || health.consecutiveFailures === 0)
  )
    return health;
  if (outcome === "success")
    return {
      ...initialPromotionExecutionHealth,
      lastOccurrenceId: occurrenceId,
    };

  const day = pacificDate.format(new Date(at));
  const failedDays = health.failedDays ?? [];
  const last = failedDays.at(-1);
  // Calendar arithmetic operates on date labels in UTC to avoid DST gaps.
  const yesterday = new Date(Date.parse(day) - 86_400_000)
    .toISOString()
    .slice(0, 10);
  return {
    consecutiveFailures: health.consecutiveFailures + 1,
    lastOccurrenceId: occurrenceId,
    failedDays:
      day === last
        ? failedDays
        : last === yesterday
          ? [...failedDays, day].slice(-3)
          : [day],
    lastFailureAt: at,
    ...(result.signInReason === undefined
      ? {}
      : { signInReason: result.signInReason }),
  };
}

/** Shorter than a day so a daily retry keeps its sweep instead of drifting later. */
const SUSTAINED_RETRY_MS = 20 * 60 * 60_000;

/** Bounded spacing for safe pre-submit failures; venue deadlines still apply. */
export function promotionRetryAt(health: PromotionExecutionHealth) {
  if (health.lastFailureAt === undefined) return 0;
  if (promotionFailureSustained(health))
    return Date.parse(health.lastFailureAt) + SUSTAINED_RETRY_MS;
  const exponent = Math.max(0, Math.min(4, health.consecutiveFailures - 1));
  return Date.parse(health.lastFailureAt) + 15 * 60_000 * 2 ** exponent;
}
