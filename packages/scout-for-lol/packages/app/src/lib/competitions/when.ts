import type { CompetitionStatus } from "@scout-for-lol/data";
import { plural, scheduleLabel } from "#src/lib/server/manage.ts";

const DAY_MS = 86_400_000;
const SIX_MONTHS_MS = 183 * DAY_MS;

function daysUntil(target: Date, nowMs: number): number {
  return Math.ceil((target.getTime() - nowMs) / DAY_MS);
}

/**
 * "January 1". The year shows only when it is not this one and the date is more
 * than six months away.
 */
export function dayOf(
  date: Date | string,
  timezone: string,
  nowMs: number,
): string {
  const day = new Date(date);
  const year = (value: Date) =>
    new Intl.DateTimeFormat("en-US", {
      year: "numeric",
      timeZone: timezone,
    }).format(value);
  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    day: "numeric",
    timeZone: timezone,
    ...(Math.abs(day.getTime() - nowMs) <= SIX_MONTHS_MS ||
    year(day) === year(new Date(nowMs))
      ? {}
      : { year: "numeric" }),
  }).format(day);
}

/** "January 1 to January 31". */
export function dateRange(
  competition: {
    startDate: Date | string | null;
    endDate: Date | string | null;
    analysisTimezone: string;
  },
  nowMs: number,
): string {
  const { startDate, endDate, analysisTimezone } = competition;
  if (startDate === null || endDate === null) return "No dates set";
  return `${dayOf(startDate, analysisTimezone, nowMs)} to ${dayOf(endDate, analysisTimezone, nowMs)}`;
}

/** "9 days left", "Starts in 3 days", "Ended January 31", "Cancelled". */
export function timeLine(
  competition: {
    status: CompetitionStatus;
    startDate: Date | string | null;
    endDate: Date | string | null;
    analysisTimezone: string;
  },
  nowMs: number,
): string {
  const { status, startDate, endDate } = competition;
  if (status === "CANCELLED") return "Cancelled";
  if (status === "ENDED") {
    return endDate === null
      ? "Ended"
      : `Ended ${dayOf(endDate, competition.analysisTimezone, nowMs)}`;
  }
  const target = status === "DRAFT" ? startDate : endDate;
  if (target === null) return status === "DRAFT" ? "Not started" : "Running";
  const days = daysUntil(new Date(target), nowMs);
  if (status === "DRAFT") {
    return days <= 1
      ? "Starts within a day"
      : `Starts in ${plural(days, "day")}`;
  }
  return days <= 1 ? "Less than a day left" : `${plural(days, "day")} left`;
}

/** "Pacific time", "British time". */
export function zoneName(timezone: string): string {
  const name = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    timeZoneName: "longGeneric",
  })
    .formatToParts(new Date())
    .find((part) => part.type === "timeZoneName")?.value;
  return (name ?? timezone).replace(/ Time$/, " time");
}

/** "Sundays at midnight", with the zone only when it isn't the viewer's. */
export function scheduleIn(
  cron: string,
  timezone: string,
  viewerTimezone: string,
): string {
  const when = scheduleLabel(cron);
  const zone = zoneName(timezone);
  return zone === zoneName(viewerTimezone) ? when : `${when}, ${zone}`;
}
