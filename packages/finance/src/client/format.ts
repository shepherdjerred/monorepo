/** How money, dates and counts are written. Dates are ledger days, not times. */

const MINUS = "\u{2212}";

function digits(value: number, fractionDigits: number): string {
  return Math.abs(value).toLocaleString("en-US", {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  });
}

/** Whole dollars, e.g. "$1,234" or "−$56". */
export function dollars(value: number): string {
  return `${Math.round(value) < 0 ? MINUS : ""}$${digits(Math.round(value), 0)}`;
}

/** Whole dollars with a plus or minus sign. */
export function signedDollars(value: number): string {
  return Math.round(value) > 0 ? `+${dollars(value)}` : dollars(value);
}

/** Dollars and cents. */
export function cents(value: number): string {
  return `${value < 0 ? MINUS : ""}$${digits(value, 2)}`;
}

export function signedCents(value: number): string {
  return value > 0 ? `+${cents(value)}` : cents(value);
}

/** Short enough for an axis, e.g. "$206K". */
export function shortDollars(value: number): string {
  const size = Math.abs(value);
  const sign = value < 0 ? MINUS : "";
  if (size >= 1e6) return `${sign}$${(size / 1e6).toFixed(2)}M`;
  if (size >= 1e4) return `${sign}$${String(Math.round(size / 1e3))}K`;
  if (size >= 1e3) return `${sign}$${(size / 1e3).toFixed(1)}K`;
  return `${sign}$${String(Math.round(size))}`;
}

export function percentOfBps(bps: number): string {
  const percent = Math.round(bps / 100);
  return `${percent < 0 ? MINUS : ""}${String(Math.abs(percent))}%`;
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
}

function formatter(options: Intl.DateTimeFormatOptions) {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    ...options,
  });
  return (day: string) => format.format(new Date(`${day}T00:00:00.000Z`));
}

const dayAndMonth = formatter({ month: "short", day: "numeric" });
const dayMonthYear = formatter({
  month: "short",
  day: "numeric",
  year: "numeric",
});
const monthName = formatter({ month: "long" });
const monthShort = formatter({ month: "short" });

export const longDay = formatter({
  weekday: "long",
  month: "long",
  day: "numeric",
  year: "numeric",
});

/** "Dec 5", with the year when it is not the year of `today`. */
export function shortDay(day: string, today: string): string {
  return day.slice(0, 4) === today.slice(0, 4)
    ? dayAndMonth(day)
    : dayMonthYear(day);
}

/** "December", with the year when it is not the year of `today`. */
export function longMonth(month: string, today: string): string {
  const name = monthName(`${month}-01`);
  const year = month.slice(0, 4);
  return year === today.slice(0, 4) ? name : `${name} ${year}`;
}

export function shortMonth(month: string): string {
  return monthShort(`${month}-01`);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
}

/** The person's own calendar day, for a date they type in. */
export function localToday(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
  }).format(now);
}

/** A moment, as a day in the ledger's time zone. */
export function dayOf(moment: string): string {
  return localToday(new Date(moment));
}

/** What a list says when nobody has filed something yet. */
export const NOT_SORTED = "Not sorted yet";

export function categoryLabel(category: string | null): string {
  return category === null || category === "Uncategorized"
    ? NOT_SORTED
    : category;
}
