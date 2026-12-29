import {
  MAX_SHEET_COLUMNS,
  MAX_SHEET_ROWS,
  MAX_WORKBOOK_CELLS,
  spreadsheetLimit,
  type Cell,
  type Sheet,
  type SheetRow,
} from "#shared/spreadsheet-data.ts";
import {
  workbookArchive,
  workbookUnreadable,
} from "#shared/workbook-archive.ts";
import { parseWorkbookXml } from "./archive.ts";

const MAX_SHEETS = 64;
const BASE = "https://workbook.invalid/";
const DATE_FORMATS = new Set([14, 15, 16, 17, 22]);
const MAX_EXCEL_ROW = 1_048_576;

function children(element: Element | undefined, name: string): Element[] {
  return element === undefined
    ? []
    : [...element.children].filter((child) => child.localName === name);
}

function first(element: Element, name: string): Element | undefined {
  return children(element, name)[0];
}

/** Read only the text and rich text runs, leaving pronunciation metadata out. */
function stringValue(element: Element): string {
  const plain = first(element, "t");
  return (
    plain?.textContent ??
    children(element, "r")
      .map((run) => first(run, "t")?.textContent ?? "")
      .join("")
  );
}

function workbookPart(
  archive: ReadonlyMap<string, string>,
  path: string,
): Element {
  const source = archive.get(path);
  return source === undefined ? workbookUnreadable() : parseWorkbookXml(source);
}

type Relationship = { path: string; kind: string };

function relationships(root: Element): Map<string, Relationship> {
  const links = new Map<string, Relationship>();
  for (const link of children(root, "Relationship")) {
    if (link.getAttribute("TargetMode") === "External") continue;
    const id = link.getAttribute("Id");
    const target = link.getAttribute("Target");
    const kind = link.getAttribute("Type")?.split("/").at(-1);
    if (id === null || target === null || kind === undefined)
      workbookUnreadable();
    const url = new URL(target, `${BASE}xl/workbook.xml`);
    if (
      url.origin !== new URL(BASE).origin ||
      url.search !== "" ||
      url.hash !== ""
    )
      continue;
    links.set(id, { path: decodeURIComponent(url.pathname.slice(1)), kind });
  }
  return links;
}

type WorkbookValues = {
  readonly strings: readonly string[];
  readonly dates: ReadonlySet<number>;
  readonly date1904: boolean;
};

function dateStyles(styles: Element): Set<number> {
  const formatIds = new Set(DATE_FORMATS);
  for (const format of children(first(styles, "numFmts"), "numFmt")) {
    const code = format.getAttribute("formatCode") ?? "";
    if (/[yd]/iu.test(code.replaceAll(/"[^"]*"|\\.|\[[^\]]*\]/gu, ""))) {
      formatIds.add(Number(format.getAttribute("numFmtId")));
    }
  }
  return new Set(
    children(first(styles, "cellXfs"), "xf").flatMap((style, index) =>
      formatIds.has(Number(style.getAttribute("numFmtId"))) ? [index] : [],
    ),
  );
}

function dateValue(serial: number, date1904: boolean): string {
  const days = date1904 ? serial : serial - (serial >= 60 ? 1 : 0);
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 31);
  const date = new Date(epoch + Math.round(days * 86_400_000));
  if (!Number.isFinite(date.valueOf())) return String(serial);
  const iso = date.toISOString();
  return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, -14) : iso;
}

function cellValue(cell: Element, values: WorkbookValues): Cell {
  const inline = first(cell, "is");
  if (inline !== undefined) return stringValue(inline);
  const raw = first(cell, "v")?.textContent;
  if (raw === undefined) return null;
  switch (cell.getAttribute("t")) {
    case "s": {
      const shared = values.strings[Number(raw)];
      return shared ?? workbookUnreadable();
    }
    case "b":
      return raw === "1" ? "TRUE" : "FALSE";
    case null:
    case "n": {
      if (raw === "") return null;
      const number = Number(raw);
      if (!Number.isFinite(number)) return raw;
      return values.dates.has(Number(cell.getAttribute("s")))
        ? dateValue(number, values.date1904)
        : number;
    }
    default:
      return raw;
  }
}

function columnOf(cell: Element, previous: number): number {
  const address = cell.getAttribute("r");
  if (address === null) return previous + 1;
  const letters = /^[A-Z]{1,3}(?=[1-9]\d*$)/u.exec(address)?.[0];
  if (letters === undefined) workbookUnreadable();
  let column = 0;
  for (const letter of letters)
    column = column * 26 + (letter.codePointAt(0) ?? 64) - 64;
  return column;
}

function readRowCells(
  row: Element,
  values: WorkbookValues,
  count: { cells: number },
): Cell[] {
  const cells: Cell[] = [];
  let previousColumn = 0;
  for (const cell of children(row, "c")) {
    const column = columnOf(cell, previousColumn);
    if (column <= previousColumn) workbookUnreadable();
    if (column > MAX_SHEET_COLUMNS) spreadsheetLimit();
    count.cells += 1;
    if (count.cells > MAX_WORKBOOK_CELLS) spreadsheetLimit();
    // Values stay sparse when the original row skips columns.
    cells[column - 1] = cellValue(cell, values);
    previousColumn = column;
  }
  return cells;
}

function parseSheet(
  root: Element,
  name: string,
  values: WorkbookValues,
  count: { cells: number; rows: number },
): Sheet {
  const rows: SheetRow[] = [];
  let previousRow = 0;
  let columns = 0;
  for (const row of children(first(root, "sheetData"), "row")) {
    const rowNumber = Number(row.getAttribute("r") ?? previousRow + 1);
    if (
      !Number.isInteger(rowNumber) ||
      rowNumber <= previousRow ||
      rowNumber > MAX_EXCEL_ROW
    )
      workbookUnreadable();
    previousRow = rowNumber;
    count.rows += 1;
    if (count.rows > MAX_SHEET_ROWS) spreadsheetLimit();
    const cells = readRowCells(row, values, count);
    columns = Math.max(columns, cells.length);
    rows.push({ number: rowNumber, cells });
  }
  return { name, columns, rows };
}

function partOf(
  archive: ReadonlyMap<string, string>,
  links: Iterable<Relationship>,
  kind: string,
): Element | undefined {
  for (const link of links)
    if (link.kind === kind) return workbookPart(archive, link.path);
  return undefined;
}

function sheetLink(
  sheet: Element,
  links: ReadonlyMap<string, Relationship>,
): Relationship {
  const id =
    sheet.getAttributeNS(
      "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
      "id",
    ) ??
    sheet.getAttributeNS(
      "http://purl.oclc.org/ooxml/officeDocument/relationships",
      "id",
    );
  const link = id === null ? undefined : links.get(id);
  return link ?? workbookUnreadable();
}

export function parseXlsx(bytes: Uint8Array): Sheet[] {
  const archive = workbookArchive(bytes);
  const workbook = workbookPart(archive, "xl/workbook.xml");
  const links = relationships(
    workbookPart(archive, "xl/_rels/workbook.xml.rels"),
  );
  const styles = partOf(archive, links.values(), "styles");
  const sharedStrings = partOf(archive, links.values(), "sharedStrings");
  const values: WorkbookValues = {
    strings: children(sharedStrings, "si").map((element) =>
      stringValue(element),
    ),
    dates: styles === undefined ? new Set() : dateStyles(styles),
    date1904: /^(?:1|true)$/u.test(
      first(workbook, "workbookPr")?.getAttribute("date1904") ?? "",
    ),
  };
  const sheets = children(first(workbook, "sheets"), "sheet");
  if (sheets.length > MAX_SHEETS) spreadsheetLimit();
  const count = { cells: 0, rows: 0 };
  return sheets.flatMap((sheet) => {
    const link = sheetLink(sheet, links);
    if (link.kind !== "worksheet") return [];
    const name = sheet.getAttribute("name");
    if (name === null || name.length > 31) workbookUnreadable();
    return [parseSheet(workbookPart(archive, link.path), name, values, count)];
  });
}
