import { HORIZONS } from "@shepherdjerred/storm-stats/shared/explore.ts";
import type { ServerExploreResponse } from "@shepherdjerred/storm-stats/shared/next/server-explore.ts";

export type CsvValue = string | number | null;

function cell(value: CsvValue): string {
  if (value === null) return "";
  if (typeof value === "number") return String(value);
  // A leading quote keeps a spreadsheet from running a name as a formula.
  const safe = /^\s*[=+@-]/u.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function toCsv(rows: readonly (readonly CsvValue[])[]): string {
  return rows
    .map((row) => row.map((value) => cell(value)).join(","))
    .join("\r\n");
}

export function downloadCsv(
  name: string,
  rows: readonly (readonly CsvValue[])[],
): void {
  const href = URL.createObjectURL(
    new Blob([toCsv(rows)], { type: "text/csv;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = href;
  link.download = `storm-${name}.csv`;
  link.click();
  setTimeout(() => {
    URL.revokeObjectURL(href);
  }, 1000);
}

const CSV_RATE = [
  "returned",
  "eligible",
  "percent",
  "live",
  "pending",
  "unavailable",
] as const;

/** Each join week's return numbers, a line for each window. */
export function cohortCsv(
  cohorts: ServerExploreResponse["cohorts"],
): CsvValue[][] {
  const rows = cohorts.flatMap(({ week, size, rates }) =>
    HORIZONS.map((key) => [
      week,
      size,
      key,
      ...CSV_RATE.map((field) => rates[key][field]),
    ]),
  );
  return [["week", "new_players", "window", ...CSV_RATE], ...rows];
}
