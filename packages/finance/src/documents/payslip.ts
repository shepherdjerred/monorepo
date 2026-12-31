/**
 * Workday payslips printed to PDF, one payslip per page.
 *
 * Tables sit side by side and leave empty cells blank, so an amount belongs to
 * the "this period" column only if it ends where that column's total ends.
 * Taking the first amount on a row would read a one-time bonus's year-to-date
 * figure as if it were paid every period.
 */

import {
  absCents,
  type Cents,
  sumCents,
} from "@shepherdjerred/finance/engine/money.ts";
import { tryParseDollarsToCents } from "@shepherdjerred/finance/enrichment/vendors/utils.ts";
import {
  withNamedAmounts,
  type WorkdayPayslipLine,
} from "@shepherdjerred/finance/enrichment/vendors/workday-payslip.ts";
import type { DocumentRecords, PayslipRecord } from "./records.ts";
import {
  clipLines,
  moneyCells,
  moneyOnLine,
  type PdfLine,
  pdfPages,
  statementDate,
} from "./text.ts";
import { type DocumentContent, DocumentParseError } from "./types.ts";

const PAGE_WIDTH = 612;
/** Where the right-hand table starts, in each of the page's two bands. */
const TAXES_LEFT = 370;
const LOWER_RIGHT_LEFT = 305;
/** Amounts in one column end within a point or two of each other. */
const COLUMN_TOLERANCE = 10;
const ROUNDING_CENTS = 2n;

type Section = {
  readonly lines: readonly WorkdayPayslipLine[];
  readonly totalCents: Cents;
};

/** A row's name, without its date range, hours and rate. */
function rowLabel(text: string): string {
  const firstAmount = text.search(/\(?-?\$?[\d,]+\.\d{2}/);
  return (firstAmount === -1 ? text : text.slice(0, firstAmount))
    .replace(/\d{2}\/\d{2}\/\d{4}\s*-\s*\d{2}\/\d{2}\/\d{4}/, "")
    .replace(/(?:\s+\d+(?:\.\d+)?)+\s*$/, "")
    .trim();
}

function amountEndingAt(line: PdfLine, right: number): Cents | undefined {
  const cell = moneyCells(line).find(
    ({ right: end }) => Math.abs(end - right) <= COLUMN_TOLERANCE,
  );
  return cell === undefined ? undefined : tryParseDollarsToCents(cell.text);
}

/** A heading, its rows, and a closing row that repeats the heading. */
function readSection(
  lines: readonly PdfLine[],
  heading: string,
): Section | undefined {
  const start = lines.findIndex((line) => line.text.startsWith(heading));
  const length = lines
    .slice(start + 1)
    .findIndex(
      (line) => rowLabel(line.text) === heading && moneyCells(line).length > 0,
    );
  const totalLine = lines[start + 1 + length];
  if (start === -1 || length === -1 || totalLine === undefined) {
    return undefined;
  }
  const column = moneyCells(totalLine)[0]?.right ?? 0;
  const rows: WorkdayPayslipLine[] = [];
  for (const line of lines.slice(start + 1, start + 1 + length)) {
    const label = rowLabel(line.text);
    const amountCents = amountEndingAt(line, column);
    // No amount in this column: the row is only here for its yearly total.
    if (amountCents !== undefined && /[a-z]/i.test(label)) {
      rows.push({ label, amountCents });
    }
  }
  return { lines: rows, totalCents: amountEndingAt(totalLine, column) ?? 0n };
}

function assertClose(what: string, actual: Cents, expected: Cents): void {
  if (absCents(actual - expected) > ROUNDING_CENTS) {
    throw new DocumentParseError(
      "inconsistent_figures",
      `${what} do not add up to the printed total`,
    );
  }
}

/** Reads a section and checks it against its total and the summary row. */
function checkedSection(
  lines: readonly PdfLine[],
  heading: string,
  summaryCents?: Cents,
): readonly WorkdayPayslipLine[] {
  const section = readSection(lines, heading) ?? { lines: [], totalCents: 0n };
  assertClose(
    `${heading} rows`,
    sumCents(section.lines.map((line) => line.amountCents)),
    section.totalCents,
  );
  if (summaryCents !== undefined) {
    assertClose(`${heading} rows`, section.totalCents, summaryCents);
  }
  return section.lines;
}

function readHeader(lines: readonly PdfLine[]) {
  const headingAt = lines.findIndex((line) =>
    line.text.includes("Pay Period Begin"),
  );
  const company = lines[headingAt]?.cells.find(
    (cell) => cell.text.trim() === "Company",
  );
  const nextColumn = lines[headingAt]?.cells.find(
    (cell) => company !== undefined && cell.left > company.left,
  );
  const values = lines[headingAt + 1];
  const [periodStart, periodEnd, payDate] = [
    ...(values?.text ?? "").matchAll(/\d{2}\/\d{2}\/\d{4}/g),
  ].map((match) => statementDate(match[0]));
  if (
    company === undefined ||
    nextColumn === undefined ||
    values === undefined ||
    periodStart === undefined ||
    periodEnd === undefined ||
    payDate === undefined
  ) {
    throw new DocumentParseError(
      "unrecognized_layout",
      "No employer and pay period row",
    );
  }
  const [employer] = clipLines([values], company.left - 1, nextColumn.left - 1);
  return { employer: employer?.text ?? "", periodStart, periodEnd, payDate };
}

function readSummary(lines: readonly PdfLine[]) {
  const row = lines.find((line) => line.text.startsWith("Current "));
  const [, gross, preTax, taxes, postTax, net] = moneyOnLine(row?.text ?? "");
  if (
    gross === undefined ||
    preTax === undefined ||
    taxes === undefined ||
    postTax === undefined ||
    net === undefined
  ) {
    throw new DocumentParseError(
      "unrecognized_layout",
      "No summary row for the current period",
    );
  }
  return {
    grossPayCents: gross,
    preTaxDeductionsCents: preTax,
    employeeTaxesCents: taxes,
    postTaxDeductionsCents: postTax,
    netPayCents: net,
  };
}

function parsePage(lines: readonly PdfLine[]): PayslipRecord {
  const header = readHeader(lines);
  const summary = readSummary(lines);
  const upperRight = clipLines(lines, TAXES_LEFT, PAGE_WIDTH);
  const lowerRight = clipLines(lines, LOWER_RIGHT_LEFT, PAGE_WIDTH);
  const { employer, ...dates } = header;

  // Earnings are not checked against gross pay: Workday leaves reimbursements
  // out of gross and counts imputed income in it.
  const payslip = withNamedAmounts({ ...dates, ...summary }, [
    ...checkedSection(clipLines(lines, 0, TAXES_LEFT), "Earnings"),
    ...checkedSection(upperRight, "Employee Taxes", summary.employeeTaxesCents),
    ...checkedSection(
      lines,
      "Pre Tax Deductions",
      summary.preTaxDeductionsCents,
    ),
    ...checkedSection(
      lowerRight,
      "Post Tax Deductions",
      summary.postTaxDeductionsCents,
    ),
  ]);
  return {
    ...payslip,
    employer,
    lines: [...payslip.lines],
    employerLines: [
      ...checkedSection(
        clipLines(lines, 0, LOWER_RIGHT_LEFT),
        "Employer Paid Benefits",
      ),
    ],
  };
}

export function parsePayslips(content: DocumentContent): DocumentRecords {
  const pages = pdfPages(content).filter((page) =>
    page.some((line) => line.text.includes("Pay Period Begin")),
  );
  if (pages.length === 0) {
    throw new DocumentParseError("unrecognized_layout", "Not a payslip");
  }
  return { type: "payslips", items: pages.map((page) => parsePage(page)) };
}
