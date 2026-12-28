import {
  dayKeyInTimeZone,
  sanitizeTimeZone,
} from "@shepherdjerred/orange/shared/timezone.ts";
import type { ChronoFilter } from "@shepherdjerred/orange/shared/types.ts";
import type {
  HnStore,
  StoryRankRecord,
} from "@shepherdjerred/orange/server/store-types.ts";

export const FRONT_PAGE_SIZE = 30;
export const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
// Covers all IANA offsets (-12h to +14h) plus DST transitions when querying by UTC bounds.
const TZ_PAD_MS = 15 * HOUR_MS;

/** A story that has been on the front page. */
export type FrontPageRecord = StoryRankRecord & { readonly frontPageAt: Date };

export type ChronoDay = {
  /** Calendar day the stories reached the front page in the requested timezone, as `YYYY-MM-DD`. */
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

function shiftIsoCalendarDay(isoDay: string, deltaDays: number): string {
  return new Date(Date.parse(`${isoDay}T00:00:00.000Z`) + deltaDays * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

/** Groups stories by the calendar day they reached the front page, newest first. */
function groupByDay(
  rows: readonly StoryRankRecord[],
  timeZone: string,
): ChronoDay[] {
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
    ...Map.groupBy(sorted, (row) =>
      dayKeyInTimeZone(row.frontPageAt, timeZone),
    ).entries(),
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
  timeZone = "UTC",
): ChronoDay[] {
  return groupByDay(rows, sanitizeTimeZone(timeZone)).map((day) =>
    selectDay(day, filter),
  );
}

/**
 * One page of the chronological view. Pages hold whole calendar days in the
 * viewer's timezone, because a day's top stories can only be chosen from all
 * of its stories.
 */
export async function loadChronoPage(
  store: Pick<
    HnStore,
    "latestFrontPageAt" | "listCurrentFrontPageStories" | "listFrontPageStories"
  >,
  input: {
    readonly filter: ChronoFilter;
    readonly beforeDay: string | null;
    readonly timeZone?: string | undefined;
  },
): Promise<{
  readonly days: readonly ChronoDay[];
  readonly nextBeforeDay: string | null;
}> {
  const tz = sanitizeTimeZone(input.timeZone);
  if (input.filter === "homepage") {
    const rows = await store.listCurrentFrontPageStories(FRONT_PAGE_SIZE);
    return {
      days: selectChronoDays(rows, input.filter, tz),
      nextBeforeDay: null,
    };
  }

  const probeBefore =
    input.beforeDay === null
      ? null
      : new Date(Date.parse(`${input.beforeDay}T00:00:00.000Z`) + TZ_PAD_MS);
  const latest = await store.latestFrontPageAt(probeBefore);
  if (latest === null) return { days: [], nextBeforeDay: null };

  const latestKey = dayKeyInTimeZone(latest, tz);
  const lastDayKey =
    input.beforeDay !== null && latestKey >= input.beforeDay
      ? shiftIsoCalendarDay(input.beforeDay, -1)
      : latestKey;
  const fromDayKey = shiftIsoCalendarDay(
    lastDayKey,
    -(DAYS_PER_PAGE[input.filter] - 1),
  );

  const queryFrom = new Date(
    Date.parse(`${fromDayKey}T00:00:00.000Z`) - TZ_PAD_MS,
  );
  const queryTo = new Date(
    Date.parse(`${lastDayKey}T00:00:00.000Z`) + DAY_MS + TZ_PAD_MS,
  );

  const [rows, older] = await Promise.all([
    store.listFrontPageStories(queryFrom, queryTo),
    store.latestFrontPageAt(queryFrom),
  ]);

  let hasOlderInWindow = false;
  const inWindow: StoryRankRecord[] = [];
  for (const row of rows) {
    if (row.frontPageAt === null) continue;
    const key = dayKeyInTimeZone(row.frontPageAt, tz);
    if (key < fromDayKey) {
      hasOlderInWindow = true;
    } else if (key <= lastDayKey) {
      inWindow.push(row);
    }
  }

  return {
    days: selectChronoDays(inWindow, input.filter, tz),
    nextBeforeDay: hasOlderInWindow || older !== null ? fromDayKey : null,
  };
}
