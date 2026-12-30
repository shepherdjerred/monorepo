import { describe, expect, test } from "vitest";
import { parsePayslipPage, payslipColumns } from "./parse-payslip.ts";
import type { PdfCell, PdfLine } from "../pdf/extract.ts";

// Cells are written as [x, text, width]. Money columns are right-aligned, so
// the fixtures give each column a consistent right edge (x + width) — that is
// what the parser keys on.
type Cell = [number, string, number];

let nextY = 700;
function line(...cells: Cell[]): PdfLine {
  nextY -= 10;
  const ordered: PdfCell[] = cells.map(([x, str, width]) => ({
    x,
    str,
    width,
  }));
  return {
    page: 1,
    y: nextY,
    text: ordered.map((c) => c.str).join(" "),
    cells: ordered,
  };
}

// The current-period amount column ends at x=286 for earnings and x=528 for
// the right-hand tables; year-to-date sits well clear of both.
type PageOptions = {
  earningsTotal: string;
  summaryTax: string;
  taxSectionTotal: string;
};

const DEFAULTS: PageOptions = {
  earningsTotal: "5,100.50",
  summaryTax: "1,250.50",
  taxSectionTotal: "1,250.50",
};

function payslipPage(
  earningsRows: PdfLine[],
  options: PageOptions = DEFAULTS,
): PdfLine[] {
  nextY = 700;
  return [
    line([37, "Name", 30], [338, "Pay Period Begin", 70]),
    line(
      [37, "Alex Rivera", 70],
      [357, "10/01/2024", 45],
      [422, "10/15/2024", 45],
      [487, "10/15/2024", 45],
    ),
    line([172, "Hours Worked", 55], [255, "Gross Pay", 40]),
    line(
      [37, "Current", 35],
      [202, "0.00", 20],
      [261, "5,120.50", 25],
      [338, "500.00", 25],
      [405, options.summaryTax, 25],
      [490, "0.00", 20],
      [548, "3,370.00", 25],
    ),
    line([189, "Earnings", 40], [449, "Employee Taxes", 60]),
    line(
      [37, "Description", 50],
      [259, "Amount", 27],
      [328, "YTD Amount", 50],
      [373, "Description", 50],
      [505, "Amount", 23],
      [561, "YTD", 15],
    ),
    ...earningsRows,
    line(
      [38, "Earnings", 40],
      [256, options.earningsTotal, 30],
      [330, "15,101.00", 40],
      [374, "Employee Taxes", 60],
      [501, options.taxSectionTotal, 27],
      [544, "5,002.00", 30],
    ),
    line([276, "Pre Tax Deductions", 80]),
    line([37, "Description", 50], [505, "Amount", 23], [561, "YTD", 15]),
    line([37, "401(k)", 30], [508, "400.25", 20], [554, "400.25", 20]),
    line([37, "Dental", 30], [515, "10.00", 13], [557, "20.00", 16]),
    line([37, "Medical", 35], [512, "84.50", 16], [554, "169.00", 20]),
    line([37, "Vision", 30], [515, "5.25", 13], [561, "10.50", 13]),
    line(
      [38, "Pre Tax Deductions", 80],
      [506, "500.00", 22],
      [553, "599.75", 22],
    ),
    line([137, "Employer Paid Benefits", 90], [356, "Taxable Wages", 60]),
  ];
}

const TAX_ROWS: Cell[][] = [
  [
    [373, "Social Security", 60],
    [508, "320.25", 20],
    [548, "1,281.00", 25],
  ],
  [
    [373, "Medicare", 40],
    [508, "79.75", 20],
    [554, "319.00", 20],
  ],
  [
    [373, "Federal Withholding", 80],
    [502, "850.50", 26],
    [548, "3,402.00", 25],
  ],
];

function earningsAndTaxes(earnings: Cell[][]): PdfLine[] {
  const rows: PdfLine[] = [];
  const count = Math.max(earnings.length, TAX_ROWS.length);
  for (let i = 0; i < count; i++) {
    rows.push(line(...(earnings[i] ?? []), ...(TAX_ROWS[i] ?? [])));
  }
  return rows;
}

const CONNECTIVITY: Cell[] = [
  [37, "Connectivity Reimbursement", 120],
  [261, "100.00", 25],
  [330, "100.00", 25],
];
const SALARY: Cell[] = [
  [37, "Regular Salary Pay", 80],
  [256, "5,000.50", 30],
  [330, "10,001.00", 40],
];
// A one-time payment that did not recur: the current-period cell is not
// printed at all, and only the year-to-date figure appears.
const SIGN_ON_BONUS_YTD_ONLY: Cell[] = [
  [37, "Sign on Bonus", 60],
  [330, "5,000.00", 40],
];

describe("parsePayslipPage", () => {
  test("reads the current period, not year to date", () => {
    const page = parsePayslipPage(
      payslipColumns(payslipPage(earningsAndTaxes([CONNECTIVITY, SALARY]))),
      1,
    );
    expect(page.earnings).toEqual([
      { label: "Connectivity Reimbursement", amount: 100 },
      { label: "Regular Salary Pay", amount: 5000.5 },
    ]);
    expect(page.payDate).toBe("2024-10-15");
    expect(page.grossPay).toBe(5120.5);
    expect(page.netPay).toBe(3370);
  });

  test("a row that paid nothing this period is left out entirely", () => {
    const page = parsePayslipPage(
      payslipColumns(
        payslipPage(
          earningsAndTaxes([CONNECTIVITY, SIGN_ON_BONUS_YTD_ONLY, SALARY]),
        ),
      ),
      1,
    );
    // The $5,000 is the running total of a bonus paid in an earlier period.
    // Reading it here would report a signing bonus on every paycheck.
    expect(page.earnings.map((e) => e.label)).not.toContain("Sign on Bonus");
    expect(page.earnings.reduce((sum, e) => sum + e.amount, 0)).toBeCloseTo(
      5100.5,
      2,
    );
  });

  test("separates the two side-by-side tables", () => {
    const page = parsePayslipPage(
      payslipColumns(payslipPage(earningsAndTaxes([CONNECTIVITY, SALARY]))),
      1,
    );
    expect(page.taxes).toEqual([
      { label: "Social Security", amount: 320.25 },
      { label: "Medicare", amount: 79.75 },
      { label: "Federal Withholding", amount: 850.5 },
    ]);
    expect(page.deductions).toEqual([
      { label: "401(k)", amount: 400.25 },
      { label: "Dental", amount: 10 },
      { label: "Medical", amount: 84.5 },
      { label: "Vision", amount: 5.25 },
    ]);
  });

  test("refuses a page whose rows do not add up to the printed total", () => {
    expect(() =>
      parsePayslipPage(
        payslipColumns(
          payslipPage(earningsAndTaxes([CONNECTIVITY, SALARY]), {
            ...DEFAULTS,
            earningsTotal: "9,999.99",
          }),
        ),
        1,
      ),
    ).toThrow(/sum of earnings rows/);
  });

  test("refuses a page whose section total disagrees with the summary", () => {
    expect(() =>
      parsePayslipPage(
        payslipColumns(
          payslipPage(earningsAndTaxes([CONNECTIVITY, SALARY]), {
            ...DEFAULTS,
            taxSectionTotal: "1,100.00",
          }),
        ),
        1,
      ),
    ).toThrow(/the employee taxes section total/);
  });
});
