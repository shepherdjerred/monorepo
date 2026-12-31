/**
 * Loan Principal & Interest (P&I) split parser for active loan servicers:
 * - Audi Financial Services (Audi S4 auto loan)
 * - Edfinancial (student loan)
 *
 * Strictly excludes retired servicers. Validates exact cent conservation
 * (`principalCents + interestCents === paymentAmountCents`).
 */

import {
  type Cents,
  absCents,
  formatCents,
} from "@shepherdjerred/finance/engine/money.ts";
import {
  type EnrichmentEmailInput,
  type EnrichmentSplitProposal,
  type EnrichmentTransactionInput,
  NOTE_PREFIX,
  type VendorMatchEvidence,
} from "@shepherdjerred/finance/enrichment/types.ts";
import {
  AUDI_ACCOUNT_PATTERN,
  AUDI_BALANCE_PATTERN,
  AUDI_INTEREST_PATTERN,
  AUDI_PAYMENT_PATTERN,
  AUDI_PRINCIPAL_PATTERN,
  EDF_BALANCE_PATTERN,
  EDF_DATE_PATTERN,
  EDF_INTEREST_PATTERN,
  EDF_PRINCIPAL_PATTERN,
  EDF_TOTAL_PATTERN,
  accumulateEdfinancialCsv,
  assertPiConservation,
  firstCapture,
  firstMatch,
  parseFlexibleIsoDate,
  parseLineCents,
  parsePatternCents,
} from "./loan-statement-parsers.ts";
import {
  allocateSignedSplits,
  daysBetween,
  extractEmailBody,
  tryParseDollarsToCents,
  isFromDomain,
} from "./utils.ts";

export type LoanServicer = "audi-financial" | "edfinancial";

export type LoanPaymentStatement = {
  readonly servicer: LoanServicer;
  readonly loanId: string;
  readonly date: string; // YYYY-MM-DD
  readonly paymentAmountCents: Cents; // positive magnitude
  readonly principalCents: Cents;
  readonly interestCents: Cents;
  readonly balanceAfterCents: Cents;
  readonly emailId?: string;
};

const AUDI_DOMAINS = ["audifinancialservices.com", "vwcredit.com"];
const EDFINANCIAL_DOMAINS = ["edfinancial.com", "edfinancial.studentaid.gov"];
const AUDI_MERCHANT_PATTERN = /\baudi\s*financial\b/i;
const EDFINANCIAL_MERCHANT_PATTERN = /\bedfinancial\b/i;

const MAX_DAYS_DIFF = 5;
const AMOUNT_TOLERANCE_CENTS = 2n;

function isFromAny(
  email: EnrichmentEmailInput,
  domains: readonly string[],
): boolean {
  return domains.some((domain) => isFromDomain(email.fromAddress, domain));
}

export function isLoanStatementEmail(email: EnrichmentEmailInput): boolean {
  return isFromAny(email, [...AUDI_DOMAINS, ...EDFINANCIAL_DOMAINS]);
}

export function parseAudiFinancialStatementText(
  text: string,
  options?: { readonly emailId?: string },
): LoanPaymentStatement | null {
  const strippedLines = text
    .split(/\r?\n/)
    .map((line) => line.replaceAll(/\s+/g, ""))
    .filter((line) => line.length > 0);

  const paymentMatch = firstMatch(strippedLines, AUDI_PAYMENT_PATTERN);
  if (paymentMatch === undefined) {
    return null;
  }

  const [, mm = "", dd = "", yyyy = "", amountRaw = ""] = paymentMatch;
  const date = `${yyyy}-${mm}-${dd}`;
  const paymentAmountCents = tryParseDollarsToCents(amountRaw);
  if (paymentAmountCents === undefined || paymentAmountCents <= 0n) {
    return null;
  }

  const principalCents = parseLineCents(strippedLines, AUDI_PRINCIPAL_PATTERN);
  const interestCents = parseLineCents(strippedLines, AUDI_INTEREST_PATTERN);
  if (principalCents === undefined || interestCents === undefined) {
    throw new Error(
      `Audi Financial statement (${date}): payment ${formatCents(paymentAmountCents)} is missing principal/interest breakdown`,
    );
  }
  assertPiConservation({
    label: "Audi Financial statement",
    date,
    principalCents,
    interestCents,
    paymentAmountCents,
  });

  const emailId = options?.emailId;
  return {
    servicer: "audi-financial",
    loanId: firstCapture(strippedLines, AUDI_ACCOUNT_PATTERN) ?? "Audi S4",
    date,
    paymentAmountCents,
    principalCents,
    interestCents,
    balanceAfterCents:
      parseLineCents(strippedLines, AUDI_BALANCE_PATTERN) ?? 0n,
    ...(emailId === undefined ? {} : { emailId }),
  };
}

export function parseEdfinancialStatementText(
  text: string,
  options?: { readonly emailId?: string },
): LoanPaymentStatement | null {
  const date = parseFlexibleIsoDate(EDF_DATE_PATTERN.exec(text)?.[1]);
  const paymentAmountCents = parsePatternCents(text, EDF_TOTAL_PATTERN);
  const principalCents = parsePatternCents(text, EDF_PRINCIPAL_PATTERN);
  const interestCents = parsePatternCents(text, EDF_INTEREST_PATTERN);

  if (
    date === undefined ||
    paymentAmountCents === undefined ||
    principalCents === undefined ||
    interestCents === undefined
  ) {
    return null;
  }

  assertPiConservation({
    label: "Edfinancial statement",
    date,
    principalCents,
    interestCents,
    paymentAmountCents,
  });

  const emailId = options?.emailId;
  return {
    servicer: "edfinancial",
    loanId: "Edfinancial",
    date,
    paymentAmountCents,
    principalCents,
    interestCents,
    balanceAfterCents: parsePatternCents(text, EDF_BALANCE_PATTERN) ?? 0n,
    ...(emailId === undefined ? {} : { emailId }),
  };
}

export function parseEdfinancialCsv(text: string): LoanPaymentStatement[] {
  const { byDate, principalAdvancedCents } = accumulateEdfinancialCsv(text);
  const results: LoanPaymentStatement[] = [];
  let runningBalanceCents = principalAdvancedCents;

  for (const [date, netted] of [...byDate.entries()].toSorted((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    if (netted.totalCents === 0n) {
      continue;
    }
    const principalCents = -netted.principalCents;
    const interestCents = -netted.interestCents;
    const paymentAmountCents = -netted.totalCents;

    assertPiConservation({
      label: "Edfinancial CSV",
      date,
      principalCents,
      interestCents,
      paymentAmountCents,
    });

    runningBalanceCents -= principalCents;
    results.push({
      servicer: "edfinancial",
      loanId: "Edfinancial",
      date,
      paymentAmountCents,
      principalCents,
      interestCents,
      balanceAfterCents: runningBalanceCents,
    });
  }

  return results;
}

export function parseLoanStatementEmail(
  email: EnrichmentEmailInput,
): LoanPaymentStatement | null {
  const body = extractEmailBody(email);
  if (isFromAny(email, AUDI_DOMAINS)) {
    return parseAudiFinancialStatementText(body, { emailId: email.id });
  }
  if (isFromAny(email, EDFINANCIAL_DOMAINS)) {
    return parseEdfinancialStatementText(body, { emailId: email.id });
  }
  return null;
}

export function buildLoanSplits(
  transactionAmountCents: Cents,
  statement: LoanPaymentStatement,
): EnrichmentSplitProposal[] {
  const labelPrefix =
    statement.servicer === "audi-financial"
      ? "Audi S4 Auto Loan"
      : "Edfinancial Student Loan";
  const principalCategory =
    statement.servicer === "audi-financial" ? "Auto Loan" : "Student Loans";

  return allocateSignedSplits(transactionAmountCents, [
    {
      label: `${labelPrefix} — Principal`,
      weightCents: statement.principalCents,
      category: principalCategory,
    },
    {
      label: `${labelPrefix} — Interest`,
      weightCents: statement.interestCents,
      category: "Loan Interest",
    },
  ]);
}

function matchesServicer(
  tx: EnrichmentTransactionInput,
  servicer: LoanServicer,
): boolean {
  const text = `${tx.merchant} ${tx.originalStatement ?? ""}`;
  return servicer === "audi-financial"
    ? AUDI_MERCHANT_PATTERN.test(text)
    : EDFINANCIAL_MERCHANT_PATTERN.test(text);
}

function findMatchingLoanStatement(
  tx: EnrichmentTransactionInput,
  statements: readonly LoanPaymentStatement[],
  usedStatements: ReadonlySet<string>,
):
  | { readonly statement: LoanPaymentStatement; readonly key: string }
  | undefined {
  const txAbs = absCents(tx.amountCents);
  for (const statement of statements) {
    if (!matchesServicer(tx, statement.servicer)) continue;
    const key = `${statement.servicer}|${statement.date}|${String(statement.paymentAmountCents)}`;
    if (usedStatements.has(key)) continue;
    const days = daysBetween(tx.date, statement.date);
    if (
      days !== undefined &&
      days <= MAX_DAYS_DIFF &&
      absCents(txAbs - statement.paymentAmountCents) <= AMOUNT_TOLERANCE_CENTS
    ) {
      return { statement, key };
    }
  }
  return undefined;
}

function buildLoanEvidence(
  tx: EnrichmentTransactionInput,
  statement: LoanPaymentStatement,
): VendorMatchEvidence {
  const splits = buildLoanSplits(tx.amountCents, statement);
  const servicerLabel =
    statement.servicer === "audi-financial"
      ? "Audi Financial (Audi S4)"
      : "Edfinancial (Student Loan)";
  const balanceNote =
    statement.balanceAfterCents > 0n
      ? ` | Bal ${formatCents(statement.balanceAfterCents)}`
      : "";

  return {
    transactionId: tx.id,
    vendor: "loan-statement",
    sourceTruth: true,
    confidence: 0.99,
    note: `${NOTE_PREFIX}${servicerLabel}: Principal ${formatCents(statement.principalCents)}, Interest ${formatCents(statement.interestCents)}${balanceNote}`,
    proposedMerchant:
      statement.servicer === "audi-financial"
        ? "Audi Financial Services"
        : "Edfinancial",
    splits,
    emailRefIds: statement.emailId === undefined ? [] : [statement.emailId],
    documentTitle: `${servicerLabel} Statement ${statement.date}`,
  };
}

export function matchLoanTransactions(
  transactions: readonly EnrichmentTransactionInput[],
  statements: readonly LoanPaymentStatement[],
): VendorMatchEvidence[] {
  const eligible = transactions
    .filter((tx) => tx.isSplit !== true)
    .toSorted((a, b) => a.date.localeCompare(b.date));

  const usedStatements = new Set<string>();
  const evidence: VendorMatchEvidence[] = [];

  for (const tx of eligible) {
    const match = findMatchingLoanStatement(tx, statements, usedStatements);
    if (match === undefined) continue;
    usedStatements.add(match.key);
    evidence.push(buildLoanEvidence(tx, match.statement));
  }

  return evidence;
}
