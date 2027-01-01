import ExcelJS from "exceljs";
import { strToU8, zipSync } from "fflate";
import { workbookArchive } from "./workbook-archive.ts";
import { parseCsv } from "./spreadsheet-data.ts";
import {
  calculateWorkbook,
  supportedWorkbookFormula,
} from "./workbook-formulas.ts";
import {
  indices,
  MAX_NATIVE_CELLS,
  MAX_WORKBOOK_COLUMNS,
  MAX_WORKBOOK_ROWS,
  parseWorkbookRange,
  type Workbook,
  type WorkbookCellValue,
  type WorkbookSheet,
  WorkbookSchema,
} from "./workbook.ts";

export const MAX_WORKBOOK_SOURCE_BYTES = 8 * 1024 * 1024;
type WorkbookFormat = "csv" | "xlsx";
const MAX_IMPORT_WARNINGS = 50;

function literal(value: WorkbookCellValue): WorkbookCellValue {
  return typeof value === "string" && /^[=']/u.test(value)
    ? `'${value}`
    : value;
}

function csvInput(text: string): WorkbookCellValue {
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/u.test(text)) {
    const value = Number(text);
    if (Number.isFinite(value) && String(value) === text) return value;
  }
  return literal(text);
}

function certifiedWorkbookArchive(bytes: Uint8Array): Uint8Array {
  const parts = workbookArchive(bytes);
  const safeParts: Record<string, Uint8Array> = {};
  let cellCount = 0;
  let sheetCount = 0;
  for (const [path, source] of parts) {
    if (
      !/^xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|(?:styles|sharedStrings)\.xml|worksheets\/sheet\d+\.xml)$/u.test(
        path,
      )
    )
      continue;
    // Open XML SDK exports can prefix spreadsheet elements with x:. Normalize
    // before both coordinate validation and ExcelJS's unprefixed tag lookup.
    const xml =
      /<x:(?:workbook|worksheet|styleSheet|sst)\b[^>]*\sxmlns:x=["']http:\/\/schemas\.openxmlformats\.org\/spreadsheetml\/2006\/main["']/u.test(
        source,
      )
        ? source.replaceAll(/<(\/?)x:/gu, "<$1").replace("xmlns:x=", "xmlns=")
        : source;
    if (/<!(?:DOCTYPE|ENTITY)/iu.test(xml))
      throw new Error("Workbook contains unsupported XML declarations.");
    if (path.startsWith("xl/worksheets/")) {
      sheetCount += 1;
      cellCount += validateWorksheetCoordinates(xml);
      if (sheetCount > 64 || cellCount > MAX_NATIVE_CELLS)
        throw new Error("Workbook exceeds the sheet or cell limit.");
    }
    safeParts[path] = strToU8(
      xml.replace(/(<\?xml[^>]*encoding=)["'][^"']+["']/iu, '$1"UTF-8"'),
    );
  }
  if (safeParts["xl/workbook.xml"] === undefined)
    throw new Error("Workbook data is missing.");
  return zipSync(safeParts);
}

function validateWorksheetCoordinates(xml: string): number {
  for (const match of xml.matchAll(/<row(?=\s|>)(?<attrs>[^>]*)>/gu)) {
    const row = Number(readAddress(match.groups?.["attrs"] ?? ""));
    if (!Number.isInteger(row) || row < 1 || row > MAX_WORKBOOK_ROWS)
      throw new Error("Workbook contains rows outside the supported range.");
  }
  let cells = 0;
  for (const match of xml.matchAll(/<c(?=\s|>)(?<attrs>[^>]*)>/gu)) {
    const address = readAddress(match.groups?.["attrs"] ?? "");
    const range = parseWorkbookRange(address);
    if (
      range === null ||
      range.endColumn > MAX_WORKBOOK_COLUMNS ||
      address.includes(":")
    )
      throw new Error("Workbook contains cells outside the supported range.");
    cells += 1;
  }
  return cells;
}

function readAddress(attributes: string): string {
  const address =
    /(?:^|\s)r\s*=\s*(?:"(?<double>[^"]+)"|'(?<single>[^']+)')/u.exec(
      attributes,
    );
  return address?.groups?.["double"] ?? address?.groups?.["single"] ?? "";
}

function importValue(value: ExcelJS.CellValue | undefined): WorkbookCellValue {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object") return literal(value);
  if (value instanceof Date) return value.toISOString();
  if ("richText" in value)
    return literal(value.richText.map((part) => part.text).join(""));
  if ("text" in value) return literal(value.text);
  if ("error" in value) return value.error;
  return "result" in value ? importValue(value.result) : null;
}

export async function importWorkbook(
  bytes: Uint8Array,
  format: WorkbookFormat,
): Promise<{ workbook: Workbook; warnings: string[] }> {
  if (bytes.length > MAX_WORKBOOK_SOURCE_BYTES)
    throw new Error("Workbook input exceeds 8 MiB.");
  const warnings: string[] = [];
  let sheets: WorkbookSheet[];
  if (format === "csv") {
    sheets = parseCsv(bytes).map((sheet) => ({
      id: crypto.randomUUID(),
      name: sheet.name,
      rows: indices(Math.max(1, sheet.rows.length)),
      columns: indices(Math.max(1, sheet.columns)),
      cells: sheet.rows.flatMap(({ number, cells }) =>
        cells.flatMap((input, index) =>
          input === "" || input === null
            ? []
            : [
                {
                  row: number,
                  column: index + 1,
                  input: typeof input === "string" ? csvInput(input) : input,
                },
              ],
        ),
      ),
    }));
  } else {
    const book = new ExcelJS.Workbook();
    const safe = certifiedWorkbookArchive(bytes);
    await book.xlsx.load(Uint8Array.from(safe).buffer);
    sheets = book.worksheets.map((sheet) => {
      const cells: WorkbookSheet["cells"] = [];
      sheet.eachRow((row, number) => {
        row.eachCell((cell, column) => {
          let input = importValue(cell.value);
          if (cell.type === ExcelJS.ValueType.Formula) {
            const formula = cell.formula;
            if (supportedWorkbookFormula(formula)) {
              input = `=${formula}`;
            } else if (warnings.length < MAX_IMPORT_WARNINGS) {
              warnings.push(
                `${sheet.name}!${cell.address}: kept the cached value for unsupported formula.`,
              );
            }
          }
          if (input !== null) cells.push({ row: number, column, input });
        });
      });
      return {
        id: crypto.randomUUID(),
        name: sheet.name,
        rows: indices(Math.max(1, sheet.rowCount)),
        columns: indices(Math.max(1, sheet.columnCount)),
        cells,
      };
    });
  }
  return {
    workbook: calculateWorkbook(WorkbookSchema.parse({ sheets })),
    warnings,
  };
}

function exportedValue(
  cell: WorkbookSheet["cells"][number],
): WorkbookCellValue {
  return cell.value === undefined ? cell.input : cell.value;
}

function csvCell(value: WorkbookCellValue): string {
  const text = value === null ? "" : String(value);
  const safe =
    typeof value === "string" && /^\s*[=+@-]/u.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

function xlsxCell(cell: WorkbookSheet["cells"][number]): ExcelJS.CellValue {
  const value = exportedValue(cell);
  if (typeof cell.input !== "string" || !cell.input.startsWith("="))
    return value;
  const formula = cell.input.slice(1);
  if (
    !supportedWorkbookFormula(formula) ||
    (typeof value === "string" && value.startsWith("#"))
  )
    return value;
  return value === null ? { formula } : { formula, result: value };
}

export async function exportWorkbook(
  workbook: Workbook,
  format: WorkbookFormat,
  name?: string,
): Promise<Uint8Array> {
  if (format === "csv") {
    const sheet =
      name === undefined
        ? workbook.sheets[0]
        : workbook.sheets.find((candidate) => candidate.name === name);
    if (sheet === undefined) throw new Error("Sheet not found.");
    const values = new Map(
      sheet.cells.map((cell) => [
        `${String(cell.row)}:${String(cell.column)}`,
        exportedValue(cell),
      ]),
    );
    return strToU8(
      sheet.rows
        .map((row) =>
          sheet.columns
            .map((column) =>
              csvCell(values.get(`${String(row)}:${String(column)}`) ?? null),
            )
            .join(","),
        )
        .join("\r\n"),
    );
  }
  const book = new ExcelJS.Workbook();
  for (const sheet of workbook.sheets) {
    const output = book.addWorksheet(sheet.name);
    for (const cell of sheet.cells) {
      output.getCell(cell.row, cell.column).value = xlsxCell(cell);
    }
  }
  return new Uint8Array(await book.xlsx.writeBuffer());
}
