import type {
  PromotionState,
  PromotionTarget,
} from "#shared/promotion/model.ts";
import { promotionDispatchAt } from "#shared/promotion/model.ts";
import { PROMOTION_TIMEZONE } from "./execution-health.ts";

/**
 * Daily targets post from 16:00 to 20:00. The 18:00 sweep picks up those whose
 * 16:00 run failed or whose interval had not ended yet.
 */
export const PROMOTION_SWEEP_HOURS = [8, 12, 16, 18, 20] as const;
export const REDDIT_OUTREACH_INTERVAL_MS = 5 * 60_000;

/** Preferred times add constraints; they never shorten the source's actual cooldown. */
export function promotionWindow(
  target: PromotionTarget,
  state: PromotionState,
  now: number,
) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: PROMOTION_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) => {
    const value = parts.find((p) => p.type === type)?.value;
    if (value === undefined) throw new Error(`Missing date part: ${type}`);
    return value;
  };
  const day = `${part("year")}-${part("month")}-${part("day")}`;
  const hour = Number(part("hour"));
  const daily = target.minimumIntervalSeconds >= 86_400;
  const inWindow = daily ? hour >= 16 && hour < 20 : hour >= 8 && hour < 22;
  const dateFormat = new Intl.DateTimeFormat("en-CA", {
    timeZone: PROMOTION_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const attemptsToday = state.attempts.filter(
    (a) =>
      a.status !== "no-action" &&
      dateFormat.format(Date.parse(a.attemptedAt)) === day,
  ).length;
  const allowed = inWindow && attemptsToday < (daily ? 1 : 4);
  const dueAt = promotionDispatchAt(target, state);
  const minute = Number(
    new Intl.DateTimeFormat("en", {
      timeZone: PROMOTION_TIMEZONE,
      minute: "numeric",
    }).format(now),
  );
  const windowEnd =
    now + (20 - hour) * 3_600_000 - minute * 60_000 - (now % 60_000);
  return {
    day,
    inWindow,
    dueAt,
    allowed,
    canDispatch: allowed && (daily ? dueAt < windowEnd : dueAt <= now),
  };
}

/** Reddit removes posts more often from an account that posts a lot. */
export const REDDIT_POSTS_PER_DAY = 3;
export const REDDIT_BACKUP_DELAY_MS = 60 * 60_000;

export function isRedditPost(target: PromotionTarget): boolean {
  return target.account === "reddit" && target.action === "repost";
}

function lastPostedAt(state: PromotionState): number {
  const last = state.attempts.findLast(
    (attempt) => attempt.status !== "no-action",
  );
  return last === undefined ? 0 : Date.parse(last.attemptedAt);
}

/** The share of posts that stayed up. A new community starts at one half. */
function survivalRate(state: PromotionState): number {
  const count = (status: string) =>
    state.attempts.filter((attempt) => attempt.status === status).length;
  const verified = count("verified");
  return (verified + 1) / (verified + count("filtered") + 2);
}

/**
 * The account makes one Reddit post a day. The community that waited longest
 * goes first. The backup has the best record of posts that stayed up, and it
 * posts only when the first post did not.
 */
export function selectRedditPosts(due: readonly PromotionState[]): string[] {
  const [first, ...others] = due.toSorted(
    (a, b) => lastPostedAt(a) - lastPostedAt(b),
  );
  if (first === undefined) return [];
  const [backup] = others.toSorted((a, b) => survivalRate(b) - survivalRate(a));
  return [first, backup].flatMap((state) => state?.targetId ?? []);
}
