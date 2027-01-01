import { IN_GAME_SECTIONS } from "#src/coach/execution-profile.ts";
import type { ExtendedPrismaClient } from "#src/database/index.ts";
import type { ExploreRateLimitIdentity } from "#src/explore/rate-limit.ts";
import { QUOTA_WINDOW_MS, type QuotaWindow } from "#src/utils/quota-buckets.ts";

export type DurableQuotaRejection = {
  reason: string;
  retryAfterSeconds: number;
};

export type QuotaClient = Pick<
  ExtendedPrismaClient,
  "scoutInteractiveRun" | "scoutCoachTurn"
>;

/**
 * The in-game coach's own allowance, per player.
 *
 * Sized for abuse protection, not cost: a player asking every thirty seconds
 * through a long game stays inside it, while a looping client or a leaked
 * credential does not. Cost is bounded where it always is, by the spend
 * ledger and the provider account budgets. In-game turns are reserved
 * `quotaExempt`, so they never count against Explore's question windows and
 * Explore's windows never refuse them; the active-run limits apply to both.
 */
export const IN_GAME_COACH_QUOTA_RULES = [
  { window: "minute", limit: 10 },
  { window: "hour", limit: 120 },
  { window: "day", limit: 400 },
] as const satisfies readonly { window: QuotaWindow; limit: number }[];

/** The same allowance for people who share no server. */
export const SOLO_IN_GAME_COACH_QUOTA_RULES = [
  { window: "minute", limit: 6 },
  { window: "hour", limit: 60 },
  { window: "day", limit: 150 },
] as const satisfies readonly { window: QuotaWindow; limit: number }[];

export function startOfWindow(now: number, durationMs: number): Date {
  return new Date(now - (now % durationMs));
}

/**
 * The in-game allowance's refusal, or null while the player has some left.
 * Counted from the coach audit rows whose champion-select or live section
 * reached the agent, which commit in the transaction that reserves each run.
 */
export async function inGameCoachQuotaRejection(
  { userId, pool }: ExploreRateLimitIdentity,
  now: number,
  database: QuotaClient,
): Promise<DurableQuotaRejection | null> {
  const rules =
    pool === "solo"
      ? SOLO_IN_GAME_COACH_QUOTA_RULES
      : IN_GAME_COACH_QUOTA_RULES;
  for (const rule of rules) {
    const durationMs = QUOTA_WINDOW_MS[rule.window];
    const start = startOfWindow(now, durationMs);
    const used = await database.scoutCoachTurn.count({
      where: {
        ownerId: userId,
        createdAt: { gte: start },
        sectionsAccepted: { hasSome: [...IN_GAME_SECTIONS] },
      },
    });
    if (used >= rule.limit) {
      return {
        reason: `You have used ${used.toString()} of ${rule.limit.toString()} in-game questions for this ${rule.window}.`,
        retryAfterSeconds: Math.max(
          1,
          Math.ceil((start.getTime() + durationMs - now) / 1000),
        ),
      };
    }
  }
  return null;
}
