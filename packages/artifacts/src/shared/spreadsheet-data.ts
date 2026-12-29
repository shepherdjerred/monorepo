import { parse } from "csv-parse/browser/esm/sync";

export const MAX_SPREADSHEET_BYTES = 8 * 1024 * 1024;
export const MAX_SHEET_COLUMNS = 128;
export const MAX_SHEET_ROWS = 50_000;
export const MAX_WORKBOOK_CELLS = 250_000;

export type Cell = number | string | null;
export type SheetRow = {
  readonly number: number;
  readonly cells: readonly Cell[];
};
export type Sheet = {
  readonly name: string;
  readonly columns: number;
  readonly rows: readonly SheetRow[];
};
export type SpreadsheetFormat = "csv" | "xlsx";

export class SpreadsheetPreviewError extends Error {}

export function spreadsheetLimit(): never {
  throw new SpreadsheetPreviewError(
    "This spreadsheet exceeds the preview limits.",
  );
}

export function parseCsv(bytes: Uint8Array): Sheet[] {
  const rows: SheetRow[] = [];
  let columns = 0;
  let cells = 0;
  // Use the per-record hook to enforce count limits before materializing a grid.
  parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes), {
    bom: true,
    relax_column_count: true,
    max_record_size: 1024 * 1024,
    on_record(record: string[]) {
      cells += record.length;
      columns = Math.max(columns, record.length);
      if (
        columns > MAX_SHEET_COLUMNS ||
        rows.length >= MAX_SHEET_ROWS ||
        cells > MAX_WORKBOOK_CELLS
      )
        spreadsheetLimit();
      rows.push({ number: rows.length + 1, cells: record });
      return null;
    },
  });
  return [{ name: "Sheet 1", columns, rows }];
}

export type SheetSort = {
  readonly column: number;
  readonly descending: boolean;
};

const collator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

function compareCells(left: Cell, right: Cell): number {
  return typeof left === "number" && typeof right === "number"
    ? left - right
    : collator.compare(String(left ?? ""), String(right ?? ""));
}

export function dataRows(
  sheet: Sheet,
  sort: SheetSort | null,
): readonly SheetRow[] {
  const rows = sheet.rows[0]?.number === 1 ? sheet.rows.slice(1) : sheet.rows;
  if (sort === null) return rows;
  const direction = sort.descending ? -1 : 1;
  return rows.toSorted((a, b) => {
    const left = a.cells[sort.column] ?? null;
    const right = b.cells[sort.column] ?? null;
    if (left === null || left === "")
      return right === null || right === "" ? 0 : 1;
    if (right === null || right === "") return -1;
    return direction * compareCells(left, right);
  });
}
