import { expect, test } from "vitest";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { newWorkbook } from "./workbook.ts";
import { applyWorkbookOps } from "./workbook-ops.ts";
import { exportWorkbook, importWorkbook } from "./workbook-io.ts";

test("imports prefixed spreadsheet tags from Open XML SDK exports", async () => {
  const sample = newWorkbook("Grants");
  sample.sheets[0]!.cells.push({ row: 1, column: 1, input: 10 });
  const archive = unzipSync(await exportWorkbook(sample, "xlsx"));
  for (const name of ["xl/workbook.xml", "xl/worksheets/sheet1.xml"]) {
    const xml = strFromU8(archive[name]!);
    archive[name] = strToU8(
      xml
        .replace('xmlns="', 'xmlns:x="')
        .replaceAll(/<(\/?)(?=[a-zA-Z])/gu, "<$1x:"),
    );
  }
  const { workbook } = await importWorkbook(zipSync(archive), "xlsx");
  expect(workbook.sheets[0]?.cells[0]?.value).toBe(10);
});

test("recalculates cross-sheet expressions and preserves references through renames", () => {
  const workbook = newWorkbook("Inputs");
  const input = workbook.sheets[0]!;
  const report = newWorkbook("Report").sheets[0]!;
  workbook.sheets.push(report);
  const next = applyWorkbookOps(workbook, [
    {
      op: "set-cells",
      sheetId: input.id,
      cells: [
        { row: 1, column: 1, input: 4 },
        { row: 2, column: 1, input: 7 },
      ],
    },
    {
      op: "set-cells",
      sheetId: report.id,
      cells: [
        { row: 1, column: 1, input: "=SUM(Inputs!A1:A2)*2" },
        { row: 2, column: 1, input: "=IF(A1>20,A1,1/0)" },
        { row: 3, column: 1, input: "=A3" },
        { row: 4, column: 1, input: "=1/0" },
      ],
    },
    { op: "rename-sheet", sheetId: input.id, name: "Actual inputs" },
  ]);
  expect(next.sheets[1]?.cells.map((cell) => cell.value)).toEqual([
    22,
    22,
    "#CYCLE!",
    "#DIV/0!",
  ]);
  expect(next.sheets[1]?.cells[0]?.input).toBe("=SUM('Actual inputs'!A1:A2)*2");
});

test("round-trips XLSX cells and keeps formula-looking CSV input literal", async () => {
  const workbook = newWorkbook();
  const sheet = workbook.sheets[0]!;
  const edited = applyWorkbookOps(workbook, [
    {
      op: "set-cells",
      sheetId: sheet.id,
      cells: [
        { row: 1, column: 1, input: 42 },
        { row: 1, column: 2, input: "=A1*2" },
      ],
    },
  ]);
  const bytes = await exportWorkbook(edited, "xlsx");
  const imported = await importWorkbook(bytes, "xlsx");
  expect(imported.workbook.sheets[0]?.cells).toEqual(edited.sheets[0]?.cells);
  const csv = await importWorkbook(new TextEncoder().encode('"=2+2"'), "csv");
  expect(csv.workbook.sheets[0]?.cells[0]?.value).toBe("=2+2");
  expect(
    new TextDecoder().decode(await exportWorkbook(csv.workbook, "csv")),
  ).toBe('"\'=2+2"');
});

test("exports calculated blanks as empty CSV values and preserves XLSX formulas", async () => {
  const workbook = newWorkbook();
  const sheet = workbook.sheets[0]!;
  const edited = applyWorkbookOps(workbook, [
    {
      op: "set-cells",
      sheetId: sheet.id,
      cells: [{ row: 1, column: 2, input: "=A1" }],
    },
  ]);
  expect(edited.sheets[0]?.cells[0]?.value).toBeNull();
  const csv = new TextDecoder().decode(await exportWorkbook(edited, "csv"));
  expect(csv.split("\r\n")[0]?.split(",").slice(0, 2)).toEqual(['""', '""']);
  const xlsx = await importWorkbook(
    await exportWorkbook(edited, "xlsx"),
    "xlsx",
  );
  expect(xlsx.workbook.sheets[0]?.cells).toEqual(edited.sheets[0]?.cells);
});
