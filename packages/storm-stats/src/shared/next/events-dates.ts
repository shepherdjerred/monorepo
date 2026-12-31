/**
 * Dates of the yearly events. A day is a Pacific calendar day written
 * `YYYY-MM-DD`; arithmetic is done in UTC, so no clock change can shift it.
 */

const DAY_MS = 86_400_000;
/** The mean month, for "in 3 months". */
const MONTH_DAYS = 30.44;

type Window = {
  /** `MM-DD`, both included. A window may cross New Year. */
  readonly firstDay: string;
  readonly lastDay: string;
};

function time(day: string): number {
  return Date.parse(`${day}T00:00:00Z`);
}

export function addDays(day: string, days: number): string {
  return new Date(time(day) + days * DAY_MS).toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((time(to) - time(from)) / DAY_MS);
}

/** The run of `window` that starts in `year`. */
export function occurrenceIn(window: Window, year: number) {
  const endYear = window.lastDay < window.firstDay ? year + 1 : year;
  return {
    year,
    firstDate: `${String(year)}-${window.firstDay}`,
    lastDate: `${String(endYear)}-${window.lastDay}`,
  };
}

/** The run that is on today, or else the next one. */
export function currentOrNextOccurrence(window: Window, today: string) {
  const year = Number(today.slice(0, 4));
  const previous = occurrenceIn(window, year - 1);
  if (previous.lastDate >= today) return previous;
  const current = occurrenceIn(window, year);
  return current.lastDate >= today ? current : occurrenceIn(window, year + 1);
}

function count(value: number, noun: string): string {
  return `${String(value)} ${noun}${value === 1 ? "" : "s"}`;
}

/** "in 16 days", "in 6 weeks", "in 3 months". */
export function inTime(days: number): string {
  if (days < 35) return `in ${count(days, "day")}`;
  if (days < 63) return `in ${count(Math.floor(days / 7), "week")}`;
  return `in ${count(Math.round(days / MONTH_DAYS), "month")}`;
}

export function startsIn(days: number): string {
  return `starts in ${count(days, "day")}`;
}

const SHORT_DATE = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

/** "Jan 3". */
export function shortDate(day: string): string {
  return SHORT_DATE.format(time(day));
}

const MONTH_NAME = new Intl.DateTimeFormat("en-US", {
  month: "long",
  timeZone: "UTC",
});

function longDate(day: string) {
  const month = MONTH_NAME.format(time(day));
  const date = String(Number(day.slice(8)));
  return { month, date, year: day.slice(0, 4) };
}

/** One run's dates: "December 24, 2026 to January 1, 2027". */
export function runDates(firstDate: string, lastDate: string): string {
  const first = longDate(firstDate);
  const last = longDate(lastDate);
  if (first.year !== last.year)
    return `${first.month} ${first.date}, ${first.year} to ${last.month} ${last.date}, ${last.year}`;
  if (firstDate === lastDate)
    return `${first.month} ${first.date}, ${first.year}`;
  const end =
    first.month === last.month ? last.date : `${last.month} ${last.date}`;
  return `${first.month} ${first.date} to ${end}, ${first.year}`;
}
