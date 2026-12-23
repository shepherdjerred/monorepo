import { Temporal } from "@js-temporal/polyfill";

const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
const dayHeaderFmt = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
  month: "short",
  day: "numeric",
  year: "numeric",
});
const exactFmt = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
});

export function formatRelativeUnix(
  unixSeconds: number,
  nowMs: number = Date.now(),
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
  return exactFmt.format(new Date(unixSeconds * 1000));
}

export function localCalendarDayKey(unixSeconds: number): string {
  const tz = Temporal.Now.timeZoneId();
  const zoned = Temporal.Instant.fromEpochMilliseconds(
    unixSeconds * 1000,
  ).toZonedDateTimeISO(tz);
  return zoned.toPlainDate().toString();
}

export function formatCalendarDayLabel(isoDay: string): string {
  const plain = Temporal.PlainDate.from(isoDay);
  const today = Temporal.Now.plainDateISO();
  if (plain.equals(today)) {
    return `Today — ${dayHeaderFmt.format(new Date(plain.year, plain.month - 1, plain.day))}`;
  }
  if (plain.equals(today.subtract({ days: 1 }))) {
    return `Yesterday — ${dayHeaderFmt.format(new Date(plain.year, plain.month - 1, plain.day))}`;
  }
  return dayHeaderFmt.format(new Date(plain.year, plain.month - 1, plain.day));
}

export function shiftIsoDay(isoDay: string, deltaDays: number): string {
  return Temporal.PlainDate.from(isoDay).add({ days: deltaDays }).toString();
}

export function todayIsoDay(): string {
  return Temporal.Now.plainDateISO().toString();
}
