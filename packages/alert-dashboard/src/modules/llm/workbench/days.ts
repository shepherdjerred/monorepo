import { Temporal } from "@js-temporal/polyfill";

import type { Range } from "./search.ts";

/** Lets one crosshair read every daily chart on a page. */
export const DAILY_CHART_SYNC = "llm-days";

/** Totals are per UTC day, so an hour or a day would be one or two points. */
export function dailyRange(range: Range): Range {
  return range === "1h" || range === "24h" ? "7d" : range;
}

export function daysBetween(since: string, until: string): readonly string[] {
  const days: string[] = [];
  let day = Temporal.PlainDate.from(since);
  const last = Temporal.PlainDate.from(until);
  while (Temporal.PlainDate.compare(day, last) <= 0) {
    days.push(day.toString());
    day = day.add({ days: 1 });
  }
  return days;
}

/** The start of a UTC day in the seconds that charts use. */
export function daySeconds(day: string): number {
  return (
    Temporal.PlainDate.from(day).toZonedDateTime("UTC").epochMilliseconds / 1000
  );
}
