/** Loan statements that print how a payment was split. */

import type { Cents } from "@shepherdjerred/finance/engine/money.ts";
import {
  type LoanPaymentStatement,
  parseAudiFinancialStatementText,
  parseEdfinancialCsv,
} from "@shepherdjerred/finance/enrichment/vendors/loan-statement.ts";
import type { DocumentRecords, LoanPaymentRecord } from "./records.ts";
import { moneyOnLine, pdfLines, statementDate, textContent } from "./text.ts";
import { type DocumentContent, DocumentParseError } from "./types.ts";

/** Keeps enough of an account number to tell two loans apart. */
function shortLoanId(accountNumber: string): string {
  return accountNumber.slice(-4);
}

function loanPayments(items: LoanPaymentRecord[]): DocumentRecords {
  return { type: "loan-payments", items };
}

/** The shared parsers throw when principal and interest miss the payment. */
function checked<T>(parse: () => T): T {
  try {
    return parse();
  } catch {
    throw new DocumentParseError(
      "inconsistent_figures",
      "Principal and interest do not add up to the payment",
    );
  }
}

/** One statement covers at most one payment; the first covers none. */
export function parseAudiStatement(content: DocumentContent): DocumentRecords {
  const text = pdfLines(content).join("\n");
  const payment: LoanPaymentStatement | null = checked(() =>
    parseAudiFinancialStatementText(text),
  );
  if (payment !== null) {
    return loanPayments([{ ...payment, loanId: shortLoanId(payment.loanId) }]);
  }
  // Glyphs are spaced apart, so whitespace means nothing in this PDF.
  if (!/PaymentsMade\**0(?!\d)/.test(text.replaceAll(/[^\S\n]/g, ""))) {
    throw new DocumentParseError(
      "unrecognized_layout",
      "No payment found on this Audi statement",
    );
  }
  return loanPayments([]);
}

export function parseEdfinancialExport(
  content: DocumentContent,
): DocumentRecords {
  const text = textContent(content, "CSV");
  const items = checked(() => parseEdfinancialCsv(text));
  if (items.length === 0) {
    throw new DocumentParseError(
      "unrecognized_layout",
      "No payments in this Edfinancial export",
    );
  }
  return loanPayments(items);
}

const PENFED_ROW = /^(\d{2}\/\d{2}\/\d{2}) (.+)$/;

type PenFedLoan = {
  readonly loanId: string;
  balanceCents: Cents | undefined;
};

/**
 * A payment prints its finance charge, its principal and the new balance. The
 * balance must fall by exactly the principal, which proves the columns.
 */
function penFedPayment(
  loan: PenFedLoan,
  date: string,
  amounts: readonly Cents[],
): LoanPaymentRecord {
  const [interestCents, principalCents, balanceAfterCents] = amounts;
  if (
    interestCents === undefined ||
    principalCents === undefined ||
    balanceAfterCents === undefined ||
    loan.balanceCents === undefined ||
    amounts.length !== 3
  ) {
    throw new DocumentParseError(
      "unrecognized_layout",
      "A PenFed loan row does not have the expected columns",
    );
  }
  if (loan.balanceCents - balanceAfterCents !== principalCents) {
    throw new DocumentParseError(
      "inconsistent_figures",
      "A PenFed loan balance did not fall by the principal paid",
    );
  }
  return {
    servicer: "penfed",
    loanId: loan.loanId,
    date,
    paymentAmountCents: interestCents + principalCents,
    principalCents,
    interestCents,
    balanceAfterCents,
  };
}

export function parsePenFedStatement(
  content: DocumentContent,
): DocumentRecords {
  const lines = pdfLines(content);
  if (!lines.includes("CONSOLIDATED STATEMENT")) {
    throw new DocumentParseError("unrecognized_layout", "Not a PenFed bill");
  }
  const items: LoanPaymentRecord[] = [];
  let loan: PenFedLoan | undefined;
  for (const [index, line] of lines.entries()) {
    const account = /^Summary for Account Number: ([\d-]+)$/.exec(line)?.[1];
    if (account !== undefined) {
      const isLoan = lines[index - 1]?.endsWith(" Loan") ?? false;
      loan = isLoan
        ? {
            loanId: shortLoanId(account.replaceAll("-", "")),
            balanceCents: undefined,
          }
        : undefined;
    }
    const [, rawDate = "", activity = ""] = PENFED_ROW.exec(line) ?? [];
    const date = statementDate(rawDate);
    if (loan === undefined || date === undefined) continue;
    const amounts = moneyOnLine(activity);
    // The opening balance and the money lent are not payments.
    if (!/^(?:Previous Balance|Ending Balance|Disbursed)/.test(activity)) {
      items.push(penFedPayment(loan, date, amounts));
    }
    loan.balanceCents = amounts.at(-1);
  }
  return loanPayments(items);
}
