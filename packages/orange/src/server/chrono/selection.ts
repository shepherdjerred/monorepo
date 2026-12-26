import type { ChronoFilter } from "@shepherdjerred/orange/shared/types.ts";
import type {
  HnStore,
  StoryRankRecord,
} from "@shepherdjerred/orange/server/store-types.ts";

export const FRONT_PAGE_SIZE = 30;
export const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/** A story that has been on the front page. */
export type FrontPageRecord = StoryRankRecord & { readonly frontPageAt: Date };

export type ChronoDay = {
  /** UTC day the stories reached the front page, as `YYYY-MM-DD`. */
  readonly day: string;
  readonly stories: readonly FrontPageRecord[];
};

// Days per page, so that each page fills a screen without a huge response.
const DAYS_PER_PAGE: Readonly<
  Record<Exclude<ChronoFilter, "homepage">, number>
> = { top10: 4, top20: 3, top50pct: 2, all: 2 };

export function utcDayStart(date: Date): Date {
  return new Date(Math.floor(date.getTime() / DAY_MS) * DAY_MS);
}

export function utcDayKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Groups stories by the UTC day they reached the front page, newest first. */
function groupByDay(rows: readonly StoryRankRecord[]): ChronoDay[] {
  const sorted = rows
    .flatMap(({ frontPageAt, ...row }) =>
      frontPageAt === null ? [] : [{ ...row, frontPageAt }],
    )
    .toSorted(
      (a, b) =>
        b.frontPageAt.getTime() - a.frontPageAt.getTime() ||
        b.itemId - a.itemId,
    );
  return [
    ...Map.groupBy(sorted, (row) => utcDayKey(row.frontPageAt)).entries(),
  ].map(([day, stories]) => ({ day, stories }));
}

/**
 * The score a story needs to be in its day's top N. This is hckrnews.com's rule:
 * N shrinks with the part of the day covered so far, and ties all qualify.
 */
export function minimumTopScore(
  stories: readonly FrontPageRecord[],
  target: number,
): number {
  const newest = stories[0];
  const oldest = stories.at(-1);
  if (newest === undefined || oldest === undefined) return 0;
  const hours = Math.trunc(
    (newest.frontPageAt.getTime() - oldest.frontPageAt.getTime()) / HOUR_MS,
  );
  const count = Math.max(1, Math.ceil((hours / 24) * target));
  const scores = stories.map((row) => row.score).toSorted((a, b) => b - a);
  return scores[Math.min(count, scores.length) - 1] ?? 0;
}

/** Picks one whole day's stories for a filter. */
function selectDay(day: ChronoDay, filter: ChronoFilter): ChronoDay {
  if (filter === "homepage" || filter === "all") return day;
  const target = {
    top10: 10,
    top20: 20,
    top50pct: Math.trunc(day.stories.length / 2),
  }[filter];
  const minimum = minimumTopScore(day.stories, target);
  return {
    day: day.day,
    stories: day.stories.filter((row) => row.score >= minimum),
  };
}

export function selectChronoDays(
  rows: readonly StoryRankRecord[],
  filter: ChronoFilter,
): ChronoDay[] {
  return groupByDay(rows).map((day) => selectDay(day, filter));
}

/**
 * One page of the chronological view. Pages hold whole UTC days, because a
 * day's top stories can only be chosen from all of its stories.
 */
export async function loadChronoPage(
  store: Pick<
    HnStore,
    "latestFrontPageAt" | "listCurrentFrontPageStories" | "listFrontPageStories"
  >,
  input: { readonly filter: ChronoFilter; readonly beforeDay: string | null },
): Promise<{
  readonly days: readonly ChronoDay[];
  readonly nextBeforeDay: string | null;
}> {
  if (input.filter === "homepage") {
    const rows = await store.listCurrentFrontPageStories(FRONT_PAGE_SIZE);
    return { days: selectChronoDays(rows, input.filter), nextBeforeDay: null };
  }
  const before =
    input.beforeDay === null
      ? null
      : new Date(`${input.beforeDay}T00:00:00.000Z`);
  const latest = await store.latestFrontPageAt(before);
  if (latest === null) return { days: [], nextBeforeDay: null };
  const lastDay = utcDayStart(latest).getTime();
  const from = new Date(lastDay - (DAYS_PER_PAGE[input.filter] - 1) * DAY_MS);
  const [rows, older] = await Promise.all([
    store.listFrontPageStories(from, new Date(lastDay + DAY_MS)),
    store.latestFrontPageAt(from),
  ]);
  return {
    days: selectChronoDays(rows, input.filter),
    nextBeforeDay: older === null ? null : utcDayKey(from),
  };
}
