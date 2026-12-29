import { z } from "zod";

export const MAX_WORKBOOK_ROWS = 50_000;
export const MAX_WORKBOOK_COLUMNS = 128;
export const MAX_NATIVE_CELLS = 250_000;
const MAX_SHEETS = 64;
const SheetName = z
  .string()
  .trim()
  .min(1)
  .max(31)
  .regex(/^[^[\]:*?/\\\p{Cc}]+$/u);
const CellInput = z.union([
  z.string().max(32_767),
  z.number(),
  z.boolean(),
  z.null(),
]);
const Row = z.number().int().min(1).max(MAX_WORKBOOK_ROWS);
const Column = z.number().int().min(1).max(MAX_WORKBOOK_COLUMNS);
const CellEdit = z.strictObject({ row: Row, column: Column, input: CellInput });
const SheetId = z.uuid();
const Sheet = z.strictObject({
  id: SheetId,
  name: SheetName,
  rows: z.array(Row).min(1).max(MAX_WORKBOOK_ROWS),
  columns: z.array(Column).min(1).max(MAX_WORKBOOK_COLUMNS),
  cells: z
    .array(CellEdit.extend({ value: CellInput.optional() }))
    .max(MAX_NATIVE_CELLS),
});
export const WorkbookSchema = z
  .strictObject({
    sheets: z.array(Sheet).min(1).max(MAX_SHEETS),
  })
  .superRefine(({ sheets }, ctx) => {
    const names = new Set(sheets.map((sheet) => sheet.name.toUpperCase()));
    const ids = new Set(sheets.map((sheet) => sheet.id));
    if (names.size !== sheets.length || ids.size !== sheets.length)
      ctx.addIssue({
        code: "custom",
        message: "Sheet names and IDs must be unique.",
      });
    let total = 0;
    for (const sheet of sheets) {
      total += sheet.cells.length;
      const cells = new Set(
        sheet.cells.map(
          ({ row, column }) => `${String(row)}:${String(column)}`,
        ),
      );
      if (
        sheet.rows.some((row, i) => row !== i + 1) ||
        sheet.columns.some((column, i) => column !== i + 1) ||
        cells.size !== sheet.cells.length ||
        sheet.cells.some(
          ({ row, column }) =>
            row > sheet.rows.length || column > sheet.columns.length,
        )
      )
        ctx.addIssue({
          code: "custom",
          message: "Invalid or duplicate sheet coordinates.",
        });
    }
    if (total > MAX_NATIVE_CELLS)
      ctx.addIssue({ code: "custom", message: "Workbook has too many cells." });
  });
export const WorkbookOpSchema = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("set-cells"),
    sheetId: SheetId,
    cells: z.array(CellEdit).min(1).max(10_000),
  }),
  z.strictObject({ op: z.literal("add-sheet"), name: SheetName }),
  z.strictObject({
    op: z.literal("rename-sheet"),
    sheetId: SheetId,
    name: SheetName,
  }),
  z.strictObject({
    op: z.literal("extend-sheet"),
    sheetId: SheetId,
    rows: z.number().int().min(0).max(MAX_WORKBOOK_ROWS),
    columns: z.number().int().min(0).max(MAX_WORKBOOK_COLUMNS),
  }),
]);
export type Workbook = z.infer<typeof WorkbookSchema>;
export type WorkbookOp = z.infer<typeof WorkbookOpSchema>;
export type WorkbookCellValue = z.infer<typeof CellInput>;
export type WorkbookSheet = Workbook["sheets"][number];

export function newWorkbook(name = "Sheet1"): Workbook {
  return {
    sheets: [
      {
        id: crypto.randomUUID(),
        name,
        rows: indices(30),
        columns: indices(12),
        cells: [],
      },
    ],
  };
}
export function indices(length: number): number[] {
  return Array.from({ length }, (_, i) => i + 1);
}
export const WorkbookRangeSchema = z
  .strictObject({
    startRow: Row,
    endRow: Row,
    startColumn: Column,
    endColumn: Column,
  })
  .refine(
    (range) =>
      range.startRow <= range.endRow && range.startColumn <= range.endColumn,
  );
export type WorkbookRange = z.infer<typeof WorkbookRangeSchema>;

function columnNumber(letters: string): number {
  let result = 0;
  for (const letter of letters.toUpperCase())
    result = result * 26 + (letter.codePointAt(0) ?? 0) - 64;
  return result;
}

export function parseWorkbookRange(text: string): WorkbookRange | null {
  const match =
    /^([A-Z]{1,3})([1-9]\d{0,4})(?::([A-Z]{1,3})([1-9]\d{0,4}))?$/iu.exec(text);
  if (match?.[1] === undefined) return null;
  const parsed = WorkbookRangeSchema.safeParse({
    startRow: Number(match[2]),
    endRow: Number(match[4] ?? match[2]),
    startColumn: columnNumber(match[1]),
    endColumn: columnNumber(match[3] ?? match[1]),
  });
  return parsed.success ? parsed.data : null;
}
