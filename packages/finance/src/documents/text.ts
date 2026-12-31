/** Reading lines, columns and tables out of an imported file. */

import type { Cents } from "@shepherdjerred/finance/engine/money.ts";
import {
  parseUsDate,
  tryParseDollarsToCents,
} from "@shepherdjerred/finance/enrichment/vendors/utils.ts";
import { parseCsvRows } from "@shepherdjerred/finance/import/csv-parser.ts";
import { type DocumentContent, DocumentParseError } from "./types.ts";

export type PdfCell = {
  readonly left: number;
  readonly right: number;
  readonly text: string;
};

export type PdfLine = {
  readonly text: string;
  readonly cells: readonly PdfCell[];
};

const MONEY = /\(?-?\$?[\d,]+\.\d{2}\)?/g;
const MONEY_CELL = /^\(?-?\$?[\d,]+\.\d{2}\)?$/;

function toLine(cells: readonly PdfCell[]): PdfLine {
  return {
    cells,
    text: cells
      .map((cell) => cell.text)
      .join(" ")
      .replaceAll(/\s+/g, " ")
      .trim(),
  };
}

/** Each page's lines. Throws when the file is not a PDF with text. */
export function pdfPages(content: DocumentContent): PdfLine[][] {
  if (content.format !== "pdf") {
    throw new DocumentParseError("wrong_format", "Expected a PDF");
  }
  const pages = content.pages.map((page) =>
    page.map((line) =>
      toLine(
        line.map(([left, width, text]) => ({
          left,
          right: left + width,
          text,
        })),
      ),
    ),
  );
  if (pages.every((page) => page.length === 0)) {
    throw new DocumentParseError("no_text", "The PDF has no readable text");
  }
  return pages;
}

export function pdfLines(content: DocumentContent): string[] {
  return pdfPages(content)
    .flat()
    .map((line) => line.text);
}

/** The part of each line that starts between two positions. */
export function clipLines(
  lines: readonly PdfLine[],
  from: number,
  to: number,
): PdfLine[] {
  return lines
    .map((line) =>
      toLine(line.cells.filter((cell) => cell.left >= from && cell.left < to)),
    )
    .filter((line) => line.cells.length > 0);
}

/** Every dollar amount on a line, left to right. */
export function moneyOnLine(line: string): Cents[] {
  return [...line.matchAll(MONEY)]
    .map((match) => tryParseDollarsToCents(match[0]))
    .filter((amount) => amount !== undefined);
}

export function moneyCells(line: PdfLine): PdfCell[] {
  return line.cells.filter((cell) => MONEY_CELL.test(cell.text.trim()));
}

/** MM/DD/YY or MM/DD/YYYY, as statements print it. */
export function statementDate(raw: string): string | undefined {
  return parseUsDate(raw.trim().replace(/^(\d+\/\d+\/)(\d{2})$/, "$120$2"));
}

export function textContent(content: DocumentContent, format: string): string {
  if (content.format !== "text") {
    throw new DocumentParseError("wrong_format", `Expected a ${format} file`);
  }
  return content.text;
}

/** Reads a CSV cell by column name; a missing column is an empty string. */
export type CsvRow = (column: string) => string;

/**
 * The rows under the header that has every one of `columns`, or undefined when
 * no such header exists. Exports put titles and balances around the table.
 */
export function csvTable(
  content: DocumentContent,
  columns: readonly string[],
): CsvRow[] | undefined {
  const rows = readCsv(textContent(content, "CSV"));
  const headerAt = rows.findIndex((row) => {
    const names = new Set(row.map((name) => name.trim()));
    return columns.every((column) => names.has(column));
  });
  const header = rows[headerAt]?.map((name) => name.trim());
  if (header === undefined) return undefined;
  return rows
    .slice(headerAt + 1)
    .map((row) => (column) => (row[header.indexOf(column)] ?? "").trim());
}

function readCsv(text: string): string[][] {
  try {
    return parseCsvRows(text);
  } catch (error) {
    throw new DocumentParseError(
      "wrong_format",
      error instanceof Error ? error.message : "The CSV could not be read",
    );
  }
}

/** A positive or negative share count such as "1,234.5". */
export function parseQuantity(raw: string): number | undefined {
  const cleaned = raw.replaceAll(",", "");
  if (!/^-?\d+(?:\.\d+)?$/.test(cleaned)) return undefined;
  return Number(cleaned);
}
