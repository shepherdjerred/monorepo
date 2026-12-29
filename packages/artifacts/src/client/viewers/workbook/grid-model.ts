import { parse } from "csv-parse/browser/esm/sync";
import { spreadsheetColumnName } from "@shepherdjerred/artifacts/workbook-anchors";

export type Coordinate = { readonly row: number; readonly column: number };
export type Bounds = {
  readonly startRow: number;
  readonly endRow: number;
  readonly startColumn: number;
  readonly endColumn: number;
};
export type CellEdit = Coordinate & { readonly text: string };
export type ShownCell = {
  readonly text: string;
  readonly input: string;
  readonly editable: boolean;
  readonly hasComment: boolean;
};

const MAX_PASTE_BYTES = 64 * 1024;
const MAX_PASTE_CELLS = 200;

export function cellKey({ row, column }: Coordinate): string {
  return `${String(row)}:${String(column)}`;
}

export function cellName({ row, column }: Coordinate): string {
  return `${spreadsheetColumnName(column)}${String(row)}`;
}

export function containsCell(bounds: Bounds, cell: Coordinate): boolean {
  return (
    cell.row >= bounds.startRow &&
    cell.row <= bounds.endRow &&
    cell.column >= bounds.startColumn &&
    cell.column <= bounds.endColumn
  );
}

export function pasteInto(
  selection: Coordinate,
  text: string,
  isWritable: (cell: Coordinate) => boolean,
): readonly CellEdit[] {
  if (new TextEncoder().encode(text).byteLength > MAX_PASTE_BYTES) {
    throw new Error("This paste is too large.");
  }
  const records: string[][] =
    text.includes("\t") || text.includes("\n")
      ? parse(text, {
          delimiter: "\t",
          relax_column_count: true,
          relax_quotes: true,
        })
      : [[text]];
  const edits = records.flatMap((record, rowOffset) =>
    record.map((value, columnOffset) => ({
      row: selection.row + rowOffset,
      column: selection.column + columnOffset,
      text: value,
    })),
  );
  if (edits.length > MAX_PASTE_CELLS)
    throw new Error("Paste at most 200 cells at once.");
  if (!edits.every((cell) => isWritable(cell)))
    throw new Error("Paste into a single requested input range.");
  return edits;
}
