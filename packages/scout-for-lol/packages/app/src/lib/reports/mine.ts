/** The words and the grouping behind "Your reports". */
import { dayPhrase } from "#src/lib/competitions/mine.ts";
import type { RouterOutputs } from "#src/lib/query/trpc.ts";

export type MineReport = RouterOutputs["report"]["mine"]["items"][number];

export const REPORT_PAGE_SIZE = 20;

const WEEKDAYS = [
  "Sundays",
  "Mondays",
  "Tuesdays",
  "Wednesdays",
  "Thursdays",
  "Fridays",
  "Saturdays",
];

export function reportPath(item: MineReport): string {
  return `/g/${item.serverId}/reports/${item.id.toString()}`;
}

/** "Daily", "Mondays", "Monthly"; a schedule with no short name shows as is. */
export function scheduleLabel(cron: string): string {
  const [minute, hour, day, month, weekday] = cron.trim().split(/\s+/);
  const once = /^\d+$/;
  if (month !== "*" || !once.test(minute ?? "") || !once.test(hour ?? "")) {
    return cron;
  }
  if (day === "*" && weekday === "*") return "Daily";
  if (day === "*") return WEEKDAYS[Number(weekday) % 7] ?? cron;
  return weekday === "*" && once.test(day ?? "") ? "Monthly" : cron;
}

/** The facts under a report's title. */
export function reportLine(report: MineReport): string {
  const schedule = scheduleLabel(report.cronExpression);
  const where =
    report.channelName === null
      ? schedule
      : `${schedule}, #${report.channelName}`;
  if (report.lastRun === null) return where;
  const ran = new Date(report.lastRun.at).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  });
  const verb = report.lastRun.status === "FAILED" ? "Failed" : "Last run";
  return `${where} · ${verb} ${ran}`;
}

export function nextRunLine(
  nextRunAt: string | Date | null,
  now: Date,
): string | undefined {
  if (nextRunAt === null) return undefined;
  const next = new Date(nextRunAt);
  // An overdue run is waiting on the scheduler, not a date to announce.
  return next < now ? undefined : `The next one is ${dayPhrase(next, now)}.`;
}

export type ReportGroup = {
  serverId: MineReport["serverId"];
  serverName: string;
  reports: MineReport[];
};

/** One group per server, in the order each server first appears. */
export function groupByServer(reports: readonly MineReport[]): ReportGroup[] {
  const groups = new Map<MineReport["serverId"], ReportGroup>();
  for (const report of reports) {
    const group = groups.get(report.serverId) ?? {
      serverId: report.serverId,
      serverName: report.serverName,
      reports: [],
    };
    group.reports.push(report);
    groups.set(report.serverId, group);
  }
  return [...groups.values()];
}
