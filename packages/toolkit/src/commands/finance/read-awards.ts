import { importWorkbook } from "@shepherdjerred/artifacts/workbook-io";

/** Transmit the schedule and its as-of date, leaving disclaimer text, account
 * details, and all other worksheets on the local machine. */
export async function readAwards(data: Uint8Array) {
  const { workbook } = await importWorkbook(data, "xlsx");
  const awards = workbook.sheets.find(
    (s) => s.name === "Restricted Stock Units",
  );
  const stamp = workbook.sheets
    .find((s) => s.name === "Disclaimer")
    ?.cells.find((c) => c.row === 1 && c.column === 1)?.input;
  const date =
    typeof stamp === "string"
      ? /\b(\d{2})\/(\d{2})\/(\d{4})\s*$/u.exec(stamp)
      : null;
  if (!awards || !date)
    throw new Error("Expected a dated Schwab Equity Details workbook");
  const rows = new Map<number, string[]>();
  for (const { row, column, input } of awards.cells) {
    if (input === null || column > 12) continue;
    const cells = rows.get(row) ?? Array.from({ length: 12 }, () => "");
    cells[column - 1] = String(input).trim();
    rows.set(row, cells);
  }
  return {
    format: "awards" as const,
    asOf: [date[3], date[1], date[2]].join("-"),
    rows: [...rows.values()],
  };
}
