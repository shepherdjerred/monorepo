import {
  indices,
  newWorkbook,
  WorkbookSchema,
  MAX_WORKBOOK_COLUMNS,
  MAX_WORKBOOK_ROWS,
  type Workbook,
  type WorkbookOp,
  type WorkbookSheet,
} from "./workbook.ts";
import {
  calculateWorkbook,
  renameWorkbookFormulaSheet,
} from "./workbook-formulas.ts";

export class WorkbookOperationError extends Error {}

function editSheet(
  sheet: WorkbookSheet,
  operation: Exclude<WorkbookOp, { op: "add-sheet" }>,
): void {
  switch (operation.op) {
    case "rename-sheet":
      sheet.name = operation.name;
      return;
    case "extend-sheet": {
      const rows = sheet.rows.length + operation.rows;
      const columns = sheet.columns.length + operation.columns;
      if (rows > MAX_WORKBOOK_ROWS || columns > MAX_WORKBOOK_COLUMNS)
        throw new WorkbookOperationError("Sheet exceeds its dimensions.");
      sheet.rows = indices(rows);
      sheet.columns = indices(columns);
      return;
    }
    case "set-cells": {
      const cells = new Map(
        sheet.cells.map((cell) => [
          `${String(cell.row)}:${String(cell.column)}`,
          cell,
        ]),
      );
      for (const edit of operation.cells) {
        if (edit.row > sheet.rows.length || edit.column > sheet.columns.length)
          throw new WorkbookOperationError("Cell is outside the sheet.");
        const key = `${String(edit.row)}:${String(edit.column)}`;
        if (edit.input === null) cells.delete(key);
        else cells.set(key, edit);
      }
      sheet.cells = [...cells.values()];
    }
  }
}

function updateReferences(
  workbook: Workbook,
  previous: string,
  next: string,
): void {
  for (const sheet of workbook.sheets) {
    for (const cell of sheet.cells) {
      if (typeof cell.input === "string" && cell.input.startsWith("=")) {
        cell.input = renameWorkbookFormulaSheet(cell.input, previous, next);
      }
    }
  }
}

export function applyWorkbookOps(
  workbook: Workbook,
  operations: readonly WorkbookOp[],
  nextSheetId = () => crypto.randomUUID(),
): Workbook {
  const next = structuredClone(workbook);
  for (const operation of operations) {
    if (operation.op === "add-sheet") {
      next.sheets.push(
        ...newWorkbook(operation.name).sheets.map((sheet) => ({
          ...sheet,
          id: nextSheetId(),
        })),
      );
    } else {
      const sheet = next.sheets.find(({ id }) => id === operation.sheetId);
      if (sheet === undefined)
        throw new WorkbookOperationError("Sheet not found.");
      if (operation.op === "rename-sheet")
        updateReferences(next, sheet.name, operation.name);
      editSheet(sheet, operation);
    }
  }
  return calculateWorkbook(WorkbookSchema.parse(next));
}
