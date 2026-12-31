import type { DocumentContent } from "@shepherdjerred/finance/documents/types.ts";

type Run = readonly [left: number, width: number, text: string];

const CHARACTER_WIDTH = 4;

export function at(left: number, text: string): Run {
  return [left, text.length * CHARACTER_WIDTH, text];
}

/** A run that ends at `right`, as amounts in a column do. */
export function endingAt(right: number, text: string): Run {
  const width = text.length * CHARACTER_WIDTH;
  return [right - width, width, text];
}

/** A PDF whose lines are plain text, or runs at given positions. */
export function pdf(
  ...pages: readonly (readonly (string | readonly Run[])[])[]
): DocumentContent {
  return {
    format: "pdf",
    pages: pages.map((lines) =>
      lines.map((line) =>
        (typeof line === "string" ? [at(40, line)] : line).map(
          ([left, width, text]): [number, number, string] => [
            left,
            width,
            text,
          ],
        ),
      ),
    ),
  };
}

export function textFile(...lines: readonly string[]): DocumentContent {
  return { format: "text", text: lines.join("\n") };
}

/** A two-week payslip: $4,000.00 gross, $2,900.00 net. */
export function payslipPage(federalTax = "500.00") {
  const row = (
    label: string,
    amount: string,
    yearToDate: string,
    right = 0,
  ): Run[] => [
    at(37 + (right === 0 ? 0 : 276), label),
    endingAt(right === 0 ? 306 : 530, amount),
    endingAt(right === 0 ? 350 : 575, yearToDate),
  ];
  return [
    [
      at(37, "Name"),
      at(145, "Company"),
      at(287, "Employee ID"),
      at(338, "Pay Period Begin"),
      at(409, "Pay Period End"),
      at(486, "Check Date"),
    ],
    [
      at(37, "Alex Example"),
      at(145, "Example Works, Inc."),
      at(287, "000001"),
      at(338, "01/01/2030"),
      at(409, "01/14/2030"),
      at(486, "01/18/2030"),
    ],
    "Current 0.00 4,000.00 210.00 800.00 90.00 2,900.00",
    "YTD 0.00 8,000.00 420.00 1,600.00 180.00 5,800.00",
    [at(189, "Earnings"), at(449, "Employee Taxes")],
    [
      at(37, "Regular Salary Pay 01/01/2030 - 01/14/2030"),
      endingAt(306, "4,000.00"),
      endingAt(350, "8,000.00"),
      at(373, "Social Security"),
      endingAt(530, "240.00"),
      endingAt(575, "480.00"),
    ],
    [
      // Paid in an earlier period: only its yearly total prints.
      at(37, "Sign on Bonus"),
      endingAt(350, "9,000.00"),
      at(373, "Federal Withholding"),
      endingAt(530, federalTax),
      endingAt(575, "1,000.00"),
    ],
    [
      at(38, "Earnings"),
      endingAt(306, "4,000.00"),
      endingAt(350, "17,000.00"),
      at(373, "WA PFL (S) - EXAMPLE"),
      endingAt(530, "60.00"),
      endingAt(575, "120.00"),
    ],
    [
      at(374, "Employee Taxes"),
      endingAt(530, "800.00"),
      endingAt(575, "1,600.00"),
    ],
    [at(143, "Pre Tax Deductions"), at(413, "Post Tax Deductions")],
    [
      ...row("401(k)", "200.00", "400.00").slice(0, 2),
      ...row("ESPP", "90.00", "180.00", 1),
    ],
    row("Medical", "10.00", "20.00").slice(0, 2),
    [
      ...row("Pre Tax Deductions", "210.00", "420.00").slice(0, 2),
      ...row("Post Tax Deductions", "90.00", "180.00", 1),
    ],
    [at(137, "Employer Paid Benefits"), at(356, "Taxable Wages")],
    row("401(k) Employer Match", "100.00", "200.00").slice(0, 2),
    row("Employer Paid Benefits", "100.00", "200.00").slice(0, 2),
  ];
}
