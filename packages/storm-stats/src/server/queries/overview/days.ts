import {
  addCalendarDays,
  toPacificDay,
} from "@shepherdjerred/storm-stats/server/time.ts";

/** The last `count` full Pacific days, which end yesterday. */
export function fullDays(
  now: Date,
  count: number,
): { readonly first: string; readonly last: string } {
  const today = toPacificDay(now);
  return {
    first: addCalendarDays(today, -count),
    last: addCalendarDays(today, -1),
  };
}

/** The UTC time `count` days before `now`, to compare stored times with. */
export function daysAgo(now: Date, count: number): string {
  return new Date(now.getTime() - count * 86_400_000).toISOString();
}
