const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
const dayHeaderFmt = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});
const exactFmt = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

let ssrClockMs: number | undefined;

/**
 * Pins relative time formatting during SSR and initial client hydration so
 * server and client render identical text.
 */
export function setSsrClock(ms: number | undefined): void {
  ssrClockMs = ms;
}

function currentNowMs(): number {
  return ssrClockMs ?? Date.now();
}

export function formatRelativeUnix(
  unixSeconds: number,
  nowMs: number = currentNowMs(),
): string {
  const deltaSeconds = Math.round(unixSeconds - nowMs / 1000);
  const abs = Math.abs(deltaSeconds);
  if (abs < 60) {
    return rtf.format(deltaSeconds, "second");
  }
  const minutes = Math.round(deltaSeconds / 60);
  if (Math.abs(minutes) < 60) {
    return rtf.format(minutes, "minute");
  }
  const hours = Math.round(deltaSeconds / 3600);
  if (Math.abs(hours) < 24) {
    return rtf.format(hours, "hour");
  }
  const days = Math.round(deltaSeconds / 86_400);
  if (Math.abs(days) < 30) {
    return rtf.format(days, "day");
  }
  const months = Math.round(deltaSeconds / (86_400 * 30));
  if (Math.abs(months) < 12) {
    return rtf.format(months, "month");
  }
  return rtf.format(Math.round(deltaSeconds / (86_400 * 365)), "year");
}

export function formatExactUnix(unixSeconds: number): string {
  return `${exactFmt.format(new Date(unixSeconds * 1000))} UTC`;
}

const DAY_MS = 86_400_000;

// Days are UTC days, as on hckrnews.com and Hacker News' own /front.
export function todayIsoDay(): string {
  return new Date(currentNowMs()).toISOString().slice(0, 10);
}

export function shiftIsoDay(isoDay: string, deltaDays: number): string {
  return new Date(Date.parse(isoDay) + deltaDays * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

export function shiftIsoMonth(isoDay: string, deltaMonths: number): string {
  const date = new Date(Date.parse(isoDay));
  date.setUTCMonth(date.getUTCMonth() + deltaMonths);
  return date.toISOString().slice(0, 10);
}

export function shiftIsoYear(isoDay: string, deltaYears: number): string {
  const date = new Date(Date.parse(isoDay));
  date.setUTCFullYear(date.getUTCFullYear() + deltaYears);
  return date.toISOString().slice(0, 10);
}

export function formatCalendarDayLabel(isoDay: string): string {
  const label = dayHeaderFmt.format(new Date(isoDay));
  const today = todayIsoDay();
  if (isoDay === today) return `Today — ${label}`;
  if (isoDay === shiftIsoDay(today, -1)) return `Yesterday — ${label}`;
  return label;
}
