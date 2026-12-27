import type { RetentionCohortRow } from "@shepherdjerred/storm-stats/shared/contract.ts";

export type ReturnWeek = 1 | 2 | 4;

function plusDays(day: string, count: number): string {
  const date = new Date(day);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

/** Both inputs are Pacific calendar dates. A DST transition never shortens a week. */
export function returnWeek(
  row: RetentionCohortRow,
  week: ReturnWeek,
  today: string,
) {
  const field = ({ 1: "week1", 2: "week2", 4: "week4" } as const)[week];
  const start = plusDays(row.cohortWeek, 7 * week);
  const end = plusDays(start, 6);
  const status =
    row.newPlayers === 0
      ? "Empty"
      : today < start
        ? "Pending"
        : today <= end
          ? "Partial"
          : "Complete";
  return {
    status,
    start,
    end,
    percent:
      status === "Empty" || status === "Pending"
        ? null
        : row[`${field}Percent`],
    retained: row[`${field}Retained`],
  };
}

export function cohortPath(cohort: string, today: string, week?: ReturnWeek) {
  const end = plusDays(cohort, 6);
  const params = new URLSearchParams({
    section: "retention",
    from: cohort,
    to: end > today ? today : end,
    cohort,
  });
  if (week !== undefined) {
    params.set("horizon", "w" + String(week));
    params.set("result", "returned");
  }
  return "/explore?" + params.toString();
}
