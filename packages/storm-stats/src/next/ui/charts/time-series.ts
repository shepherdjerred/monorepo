/** Series over days or weeks, lined up on one calendar for a chart. */
import type { ChartColor } from "./palette.ts";
import { formatCalendarDayLabel } from "@shepherdjerred/storm-stats/shared/format/format.ts";

export type TimeSeries = {
  readonly name: string;
  readonly color?: ChartColor;
  readonly points: readonly {
    /** A Pacific day, "2026-11-03". For weekly data, the week's first day. */
    readonly day: string;
    /** Null, like a day that is left out, is a gap and not a zero. */
    readonly value: number | null;
  }[];
};

const DAY_MS = 86_400_000;

function dayNumber(day: string): number {
  const time = Date.parse(`${day}T00:00:00Z`);
  if (Number.isNaN(time)) throw new TypeError(`Not a day: ${day}`);
  return time / DAY_MS;
}

export function dayFromNumber(number: number): string {
  return new Date(number * DAY_MS).toISOString().slice(0, 10);
}

/** "Nov 3, 2026", for a calendar day. */
export function formatFullDay(day: string): string {
  return `${formatCalendarDayLabel(day)}, ${day.slice(0, 4)}`;
}

/**
 * Every day (or week) from the earliest point to the latest, and each series'
 * value on each of them.
 */
export function alignSeries(series: readonly TimeSeries[], step: 1 | 7 = 1) {
  const numbers = series.flatMap(({ points }) =>
    points.map((point) => dayNumber(point.day)),
  );
  if (numbers.length === 0) return { days: [], rows: [] };
  const first = Math.min(...numbers);
  const count = (Math.max(...numbers) - first) / step + 1;
  if (!Number.isInteger(count))
    throw new TypeError("Weekly points must be whole weeks apart");
  const days = Array.from({ length: count }, (_, index) =>
    dayFromNumber(first + index * step),
  );
  const rows = series.map(({ name, points }) => {
    const byDay = new Map(points.map((point) => [point.day, point.value]));
    if (byDay.size !== points.length)
      throw new Error(`${name} has two points for one day`);
    const values = days.map((day) => byDay.get(day) ?? null);
    if (
      values.filter((value) => value !== null).length !==
      points.filter((point) => point.value !== null).length
    )
      throw new Error(`${name} has a day off the weekly grid`);
    return values;
  });
  return { days, rows };
}
