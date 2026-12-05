import type { TrendInterval } from "#shared/contract.ts";

export const DAY_MS = 86_400_000;
export const HOUR_MS = 3_600_000;

export function resolveTimeWindow(
  input: {
    readonly from?: string | undefined;
    readonly to?: string | undefined;
    readonly days: number;
  },
  now = new Date(),
): { readonly start: Date; readonly end: Date } {
  const end = input.to === undefined ? now : new Date(input.to);
  const start =
    input.from === undefined
      ? new Date(end.getTime() - input.days * DAY_MS)
      : new Date(input.from);
  return { start, end };
}

function parseUtcDateStringMs(dateStr: string): number {
  const [y = 1970, m = 1, d = 1] = dateStr
    .split("-")
    .map((v) => Number.parseInt(v, 10));
  return Date.UTC(y, m - 1, d);
}

/** Formats a Date into `YYYY-MM-DD` in a given IANA timezone. */
export function formatDateInTimezone(date: Date, timeZone: string): string {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return formatter.format(date);
}

/** Formats a Date into `YYYY-MM-DDTHH:00:00` in a given IANA timezone. */
export function formatHourInTimezone(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: string) =>
    parts.find((p) => p.type === type)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:00:00`;
}

/** Computes ISO Monday (`YYYY-MM-DD`) for a given `YYYY-MM-DD` date string. */
export function mondayOfDateString(dateStr: string): string {
  const utc = new Date(parseUtcDateStringMs(dateStr));
  const weekday = utc.getUTCDay();
  const deltaToMonday = weekday === 0 ? -6 : 1 - weekday;
  utc.setUTCDate(utc.getUTCDate() + deltaToMonday);
  return utc.toISOString().slice(0, 10);
}

/** Adds `deltaDays` calendar days to a `YYYY-MM-DD` string. */
export function addDaysToDateString(
  dateStr: string,
  deltaDays: number,
): string {
  const utc = new Date(parseUtcDateStringMs(dateStr));
  utc.setUTCDate(utc.getUTCDate() + deltaDays);
  return utc.toISOString().slice(0, 10);
}

/** Whole calendar days between two `YYYY-MM-DD` strings (`b - a`). */
export function diffDateStringsDays(a: string, b: string): number {
  return Math.round(
    (parseUtcDateStringMs(b) - parseUtcDateStringMs(a)) / DAY_MS,
  );
}

/** Returns the bucket key for a timestamp, interval, and timezone. */
export function bucketKeyForDate(
  date: Date,
  interval: TrendInterval,
  timeZone: string,
): string {
  if (interval === "hour") {
    return formatHourInTimezone(date, timeZone);
  }
  const day = formatDateInTimezone(date, timeZone);
  return interval === "week" ? mondayOfDateString(day) : day;
}

/** Generates ordered, zero-gap bucket keys across `[start, end]`. */
export function generateTimeBuckets(
  start: Date,
  end: Date,
  interval: TrendInterval,
  timeZone: string,
): string[] {
  const seen = new Set<string>();
  const buckets: string[] = [];
  const stepMs = interval === "hour" ? HOUR_MS : DAY_MS;

  for (
    let cursor = start.getTime();
    cursor <= end.getTime();
    cursor += stepMs
  ) {
    const key = bucketKeyForDate(new Date(cursor), interval, timeZone);
    if (!seen.has(key)) {
      seen.add(key);
      buckets.push(key);
    }
  }
  const endKey = bucketKeyForDate(end, interval, timeZone);
  if (!seen.has(endKey)) {
    buckets.push(endKey);
  }
  return buckets;
}

/** Returns last N UTC day strings ending at `now`'s UTC date. */
export function utcDayStrings(days: number, now = new Date()): string[] {
  const endUtc = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  );
  const startUtc = endUtc - (days - 1) * DAY_MS;
  const result: string[] = [];
  for (let offset = 0; offset < days; offset += 1) {
    result.push(
      new Date(startUtc + offset * DAY_MS).toISOString().slice(0, 10),
    );
  }
  return result;
}

/** Computes linear-interpolated percentile `p` (0..1) of numeric values. */
export function percentile(
  values: readonly number[],
  p: number,
): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 1) return sorted[0] ?? null;
  const idx = (sorted.length - 1) * p;
  const low = Math.floor(idx);
  const high = Math.ceil(idx);
  const lowVal = sorted[low] ?? 0;
  const highVal = sorted[high] ?? lowVal;
  return low === high ? lowVal : lowVal + (highVal - lowVal) * (idx - low);
}
