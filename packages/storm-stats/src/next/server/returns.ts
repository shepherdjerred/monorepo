/** Reading a join week's return numbers. */
import type { RetentionCohortRow } from "@shepherdjerred/storm-stats/shared/contract.ts";
import type { ReturnRate } from "@shepherdjerred/storm-stats/shared/explore.ts";
import { formatInt } from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { percentText } from "./numbers.ts";

export const RETURN_WEEKS = [1, 2, 4] as const;

export function plusDays(day: string, count: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

const PERCENTS = {
  1: "week1Percent",
  2: "week2Percent",
  4: "week4Percent",
} as const;

/** "Too soon" until the week begins, and "so far" until it is over. */
export function weekReturn(
  row: RetentionCohortRow,
  week: (typeof RETURN_WEEKS)[number],
  today: string,
): string {
  if (row.newPlayers === 0) return "—";
  const start = plusDays(row.cohortWeek, 7 * week);
  if (today < start) return "Too soon";
  const percent = percentText(row[PERCENTS[week]]);
  return today <= plusDays(start, 6) ? `${percent} so far` : percent;
}

export function rateText(rate: ReturnRate): string {
  if (rate.percent !== null) return percentText(rate.percent);
  return rate.pending > 0 ? "Too soon" : "No data";
}

/** "12 of 40, 3 still open". */
export function rateCounts(rate: ReturnRate): string {
  const parts = [
    ...(rate.eligible > 0
      ? [`${formatInt(rate.returned)} of ${formatInt(rate.eligible)}`]
      : []),
    ...(rate.live > 0 ? [`${formatInt(rate.live)} still open`] : []),
    ...(rate.pending > 0 && rate.eligible > 0
      ? [`${formatInt(rate.pending)} too soon`]
      : []),
    ...(rate.unavailable > 0 ? [`${formatInt(rate.unavailable)} unknown`] : []),
  ];
  return parts.join(", ");
}
