/** The words a report's schedule and runs are said in. */
import { computeNextScheduledUpdateAt } from "@scout-for-lol/data/model/competitions/competition-cron.ts";
import { dayOf, zoneName } from "#src/lib/competitions/when.ts";
import { plural } from "#src/lib/server/manage.ts";

const DAY_MS = 86_400_000;

/** "today", "tomorrow", "on Sunday", "on January 31". */
function whenSaid(target: Date, nowMs: number, timezone: string): string {
  const format = (options: Intl.DateTimeFormatOptions, value: Date) =>
    new Intl.DateTimeFormat("en-US", {
      ...options,
      timeZone: timezone,
    }).format(value);
  const date = { year: "numeric", month: "2-digit", day: "2-digit" } as const;
  const on = format(date, target);
  if (on === format(date, new Date(nowMs))) return "today";
  if (on === format(date, new Date(nowMs + DAY_MS))) return "tomorrow";
  return target.getTime() - nowMs < 6 * DAY_MS
    ? `on ${format({ weekday: "long" }, target)}`
    : `on ${dayOf(target, timezone, nowMs)}`;
}

/** "The next one is on Sunday.", from the schedules that are switched on. */
export function nextReportLine(
  reports: readonly {
    isEnabled: boolean;
    cronExpression: string;
    scheduleTimezone: string;
  }[],
  nowMs: number,
  timezone: string,
): string | undefined {
  const upcoming = reports
    .filter((report) => report.isEnabled)
    .map((report) =>
      computeNextScheduledUpdateAt(
        report.cronExpression,
        new Date(nowMs),
        report.scheduleTimezone,
      ).getTime(),
    );
  if (upcoming.length === 0) return undefined;
  const next = new Date(Math.min(...upcoming));
  return `The next one is ${whenSaid(next, nowMs, timezone)}.`;
}

type RunFacts = {
  status: string;
  deliveryState: string;
  deliveryError: string | null;
  errorMessage: string | null;
  rowsReturned: number;
};

function withReason(line: string, reason: string | null): string {
  return reason === null ? line : `${line} ${reason}`;
}

/**
 * The one line under a run that needs saying. A run that worked and was
 * posted says nothing.
 */
export function runTrouble(run: RunFacts, channel: string): string | undefined {
  if (run.status === "FAILED") return withReason("Failed.", run.errorMessage);
  if (run.status === "RUNNING") return "Running.";
  if (run.deliveryState === "FAILED") {
    return withReason(`Didn't post to ${channel}.`, run.deliveryError);
  }
  if (run.deliveryState === "UNKNOWN") {
    return withReason(`May not have posted to ${channel}.`, run.deliveryError);
  }
  return undefined;
}

/** The few words beside an earlier run: what it found, or that it did not. */
export function runNote(run: RunFacts): string {
  if (run.status === "FAILED") return "Failed";
  if (run.status === "RUNNING") return "Running";
  if (run.deliveryState === "FAILED") return "Didn't post";
  if (run.deliveryState === "UNKNOWN") return "May not have posted";
  return plural(run.rowsReturned, "result");
}

function lettersOf(text: string): string {
  return text.toLowerCase().replaceAll(/[^\p{Letter}\p{Number}]+/gu, "");
}

/** True when a description only says the title again. */
export function repeatsTitle(description: string, title: string): boolean {
  return lettersOf(description) === lettersOf(title);
}

/** "When", naming the report's own time zone when it isn't the viewer's. */
export function whenLabel(timezone: string, viewerTimezone: string): string {
  const zone = zoneName(timezone);
  return zone === zoneName(viewerTimezone) ? "When" : `When (${zone})`;
}
