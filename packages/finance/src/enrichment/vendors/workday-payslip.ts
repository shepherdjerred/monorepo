/**
 * Workday payslip text parser and payroll deposit matcher.
 *
 * Washington State payroll only:
 * - 0% state income tax (`stateIncomeTaxCents: 0n`)
 * - WA Paid Family & Medical Leave (`waPfmlCents`)
 * - WA Cares Fund / Long-Term Care (`waCaresCents`)
 *
 * Payroll direct deposits are enriched with full gross-to-net source-truth
 * notes and never split (only net pay reaches the checking account).
 */

import {
  type Cents,
  absCents,
  formatCents,
} from "@shepherdjerred/finance/engine/money.ts";
import {
  type EnrichmentEmailInput,
  type EnrichmentTransactionInput,
  NOTE_PREFIX,
  type VendorMatchEvidence,
} from "@shepherdjerred/finance/enrichment/types.ts";
import {
  daysBetween,
  extractEmailBody,
  isFromDomain,
  parseUsDate,
  tryParseDollarsToCents,
} from "./utils.ts";

export type WorkdayPayslipLine = {
  readonly label: string;
  readonly amountCents: Cents;
};

export type WorkdayPayslip = {
  readonly periodStart: string; // YYYY-MM-DD
  readonly periodEnd: string; // YYYY-MM-DD
  readonly payDate: string; // YYYY-MM-DD
  readonly state: "WA";
  readonly stateIncomeTaxCents: 0n;
  readonly grossPayCents: Cents;
  readonly netPayCents: Cents;
  readonly preTaxDeductionsCents: Cents;
  readonly postTaxDeductionsCents: Cents;
  readonly employeeTaxesCents: Cents;
  readonly federalTaxCents: Cents;
  readonly socialSecurityCents: Cents;
  readonly medicareCents: Cents;
  readonly waPfmlCents: Cents;
  readonly waCaresCents: Cents;
  readonly retirement401kPreTaxCents: Cents;
  readonly retirement401kRothCents: Cents;
  readonly esppCents: Cents;
  readonly hsaCents: Cents;
  readonly lines: readonly WorkdayPayslipLine[];
  /** Known when the payslip came from a file. */
  readonly employer?: string;
  readonly emailId?: string;
};

const WORKDAY_SUBJECT_PATTERN =
  /workday|payslip|pay\s*stub|earnings\s+statement/i;
const PAYROLL_MERCHANT_PATTERN =
  /\b(?:payroll|direct\s*deposit|salary|paycheck|workday)\b/i;

const SUMMARY_ROW_PATTERN =
  /^Current\s+[\d,.]+\s+\$?([\d,]+\.\d{2})\s+\$?([\d,]+\.\d{2})\s+\$?([\d,]+\.\d{2})\s+\$?([\d,]+\.\d{2})\s+\$?([\d,]+\.\d{2})/im;
const LABEL_MONEY_LINE =
  /^(?<label>[a-z0-9][a-z0-9 &().,/-]{1,60}?)[ \t]+(?:\d{2}\/\d{2}\/\d{4}\s*-\s*\d{2}\/\d{2}\/\d{4}[ \t]+)?\$?(?<current>[\d,]+\.\d{2})(?:[ \t]+\$?[\d,]+\.\d{2})?$/i;

const PERIOD_BEGIN_PATTERN =
  /Pay Period Begin:?[ \t]+(\d{2}\/\d{2}\/\d{4}|\d{4}-\d{2}-\d{2})/i;
const PERIOD_END_PATTERN =
  /Pay Period End:?[ \t]+(\d{2}\/\d{2}\/\d{4}|\d{4}-\d{2}-\d{2})/i;
const PAY_DATE_PATTERN =
  /(?:Check|Pay) Date:?[ \t]+(\d{2}\/\d{2}\/\d{4}|\d{4}-\d{2}-\d{2})/i;

const GROSS_PAY_PATTERN = /Gross Pay:?[ \t]+\$?([\d,]+\.\d{2})/i;
const PRE_TAX_PATTERN = /Pre[- ]?Tax Deductions:?[ \t]+\$?([\d,]+\.\d{2})/i;
const EMP_TAX_PATTERN = /Employee Taxes:?[ \t]+\$?([\d,]+\.\d{2})/i;
const POST_TAX_PATTERN = /Post[- ]?Tax Deductions:?[ \t]+\$?([\d,]+\.\d{2})/i;
const NET_PAY_PATTERN = /Net Pay:?[ \t]+\$?([\d,]+\.\d{2})/i;

const MAX_DAYS_DIFF = 5;
const AMOUNT_TOLERANCE_CENTS = 2n;

export function isWorkdayPayslipEmail(email: EnrichmentEmailInput): boolean {
  return (
    isFromDomain(email.fromAddress, "workday.com", "myworkday.com") &&
    (WORKDAY_SUBJECT_PATTERN.test(email.subject) ||
      /Pay\s+Period\s+Begin/i.test(extractEmailBody(email)))
  );
}

function normalizeDateToken(raw: string | undefined): string | undefined {
  return raw?.includes("/") === true ? parseUsDate(raw) : raw;
}

type HeaderDates = {
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly payDate: string;
};

function findInlineHeaderDates(text: string): HeaderDates | null {
  for (const line of text.split(/\r?\n/)) {
    const matches = [...line.matchAll(/\b(\d{2}\/\d{2}\/\d{4})\b/g)];
    if (matches.length < 3) {
      continue;
    }
    const [m0, m1, m2] = matches;
    const periodStart = parseUsDate(m0?.[1] ?? "");
    const periodEnd = parseUsDate(m1?.[1] ?? "");
    const payDate = parseUsDate(m2?.[1] ?? "");
    if (
      periodStart !== undefined &&
      periodEnd !== undefined &&
      payDate !== undefined
    ) {
      return { periodStart, periodEnd, payDate };
    }
  }
  return null;
}

function findLabeledHeaderDates(text: string): HeaderDates | null {
  const periodStart = normalizeDateToken(PERIOD_BEGIN_PATTERN.exec(text)?.[1]);
  const periodEnd = normalizeDateToken(PERIOD_END_PATTERN.exec(text)?.[1]);
  const payDate = normalizeDateToken(PAY_DATE_PATTERN.exec(text)?.[1]);
  if (
    periodStart !== undefined &&
    periodEnd !== undefined &&
    payDate !== undefined
  ) {
    return { periodStart, periodEnd, payDate };
  }
  return null;
}

function findHeaderDates(text: string): HeaderDates | null {
  return findInlineHeaderDates(text) ?? findLabeledHeaderDates(text);
}

function parseNamedAmount(text: string, pattern: RegExp): Cents | undefined {
  const match = pattern.exec(text);
  return match?.[1] === undefined
    ? undefined
    : tryParseDollarsToCents(match[1]);
}

function pickSummaryOrNamed(
  summaryMatch: RegExpExecArray | null,
  groupIndex: number,
  text: string,
  pattern: RegExp,
): Cents | undefined {
  const groupVal = summaryMatch?.[groupIndex];
  const fromSummary =
    groupVal === undefined ? undefined : tryParseDollarsToCents(groupVal);
  return fromSummary ?? parseNamedAmount(text, pattern);
}

function parseSummaryAmounts(text: string): {
  readonly grossPayCents: Cents;
  readonly preTaxDeductionsCents: Cents;
  readonly employeeTaxesCents: Cents;
  readonly postTaxDeductionsCents: Cents;
  readonly netPayCents: Cents;
} | null {
  const summaryMatch = SUMMARY_ROW_PATTERN.exec(text);
  const grossPayCents = pickSummaryOrNamed(
    summaryMatch,
    1,
    text,
    GROSS_PAY_PATTERN,
  );
  const netPayCents = pickSummaryOrNamed(
    summaryMatch,
    5,
    text,
    NET_PAY_PATTERN,
  );
  if (grossPayCents === undefined || netPayCents === undefined) {
    return null;
  }

  return {
    grossPayCents,
    preTaxDeductionsCents:
      pickSummaryOrNamed(summaryMatch, 2, text, PRE_TAX_PATTERN) ?? 0n,
    employeeTaxesCents:
      pickSummaryOrNamed(summaryMatch, 3, text, EMP_TAX_PATTERN) ?? 0n,
    postTaxDeductionsCents:
      pickSummaryOrNamed(summaryMatch, 4, text, POST_TAX_PATTERN) ?? 0n,
    netPayCents,
  };
}

function parseLineBreakdown(text: string): WorkdayPayslipLine[] {
  const lines: WorkdayPayslipLine[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (
      trimmed.length === 0 ||
      /^(?:Current|YTD|Description)\b/i.test(trimmed)
    ) {
      continue;
    }
    const match = LABEL_MONEY_LINE.exec(trimmed);
    if (match?.groups === undefined) {
      continue;
    }
    const label = (match.groups["label"] ?? "").trim();
    const amountCents = tryParseDollarsToCents(match.groups["current"] ?? "");
    if (amountCents === undefined || label.length === 0) {
      continue;
    }
    lines.push({ label, amountCents });
  }
  return lines;
}

function sumMatchingLines(
  lines: readonly WorkdayPayslipLine[],
  pattern: RegExp,
): Cents {
  let total = 0n;
  for (const line of lines) {
    if (pattern.test(line.label)) {
      total += line.amountCents;
    }
  }
  return total;
}

type PayslipSummary = HeaderDates &
  NonNullable<ReturnType<typeof parseSummaryAmounts>>;

/** Adds the named tax and deduction totals the note and the ledger use. */
export function withNamedAmounts(
  summary: PayslipSummary,
  lines: readonly WorkdayPayslipLine[],
): WorkdayPayslip {
  return {
    ...summary,
    state: "WA",
    stateIncomeTaxCents: 0n,
    federalTaxCents: sumMatchingLines(
      lines,
      /^Federal\s+(?:Withholding|Income\s+Tax)/i,
    ),
    socialSecurityCents: sumMatchingLines(
      lines,
      /^(?:OASDI|Social\s+Security)/i,
    ),
    medicareCents: sumMatchingLines(lines, /^Medicare/i),
    waPfmlCents: sumMatchingLines(
      lines,
      /^(?:WA\s+PFM?L|Washington\s+(?:Paid\s+Family|PFML)|WA\s+Paid\s+Family)/i,
    ),
    waCaresCents: sumMatchingLines(
      lines,
      /^(?:WA\s+Cares|WA\s+LTC|Washington\s+(?:Cares|Long[- ]Term\s+Care))/i,
    ),
    retirement401kRothCents: sumMatchingLines(
      lines,
      /401\s*\(?k.*Roth|Roth.*401\s*\(?k/i,
    ),
    retirement401kPreTaxCents: sumMatchingLines(
      lines,
      /^(?!.*Roth).*401\s*\(?k/i,
    ),
    esppCents: sumMatchingLines(lines, /\bESPP\b|Employee\s+Stock\s+Purchase/i),
    hsaCents: sumMatchingLines(lines, /\bHSA\b|Health\s+Savings/i),
    lines,
  };
}

export function parseWorkdayPayslipText(
  text: string,
  options?: { readonly emailId?: string },
): WorkdayPayslip | null {
  const dates = findHeaderDates(text);
  const summary = parseSummaryAmounts(text);
  if (dates === null || summary === null) {
    return null;
  }

  return {
    ...withNamedAmounts({ ...dates, ...summary }, parseLineBreakdown(text)),
    ...(options?.emailId === undefined ? {} : { emailId: options.emailId }),
  };
}

export function parseWorkdayPayslipEmail(
  email: EnrichmentEmailInput,
): WorkdayPayslip | null {
  if (!isWorkdayPayslipEmail(email)) {
    return null;
  }
  return parseWorkdayPayslipText(extractEmailBody(email), {
    emailId: email.id,
  });
}

function formatPayslipNote(payslip: WorkdayPayslip): string {
  const parts = [
    `Gross ${formatCents(payslip.grossPayCents)}`,
    `Fed ${formatCents(payslip.federalTaxCents)}`,
    `SS ${formatCents(payslip.socialSecurityCents)}`,
    `Med ${formatCents(payslip.medicareCents)}`,
    "WA Tax $0.00",
  ];
  const optionalLines: readonly [string, Cents][] = [
    ["WA PFML", payslip.waPfmlCents],
    ["WA Cares", payslip.waCaresCents],
    ["401k", payslip.retirement401kPreTaxCents],
    ["Roth 401k", payslip.retirement401kRothCents],
    ["ESPP", payslip.esppCents],
    ["HSA", payslip.hsaCents],
  ];
  for (const [label, cents] of optionalLines) {
    if (cents > 0n) {
      parts.push(`${label} ${formatCents(cents)}`);
    }
  }
  parts.push(`Net ${formatCents(payslip.netPayCents)}`);
  return `${NOTE_PREFIX}Workday Payslip (${payslip.periodStart} to ${payslip.periodEnd}): ${parts.join(" | ")}`;
}

/** Banks often name a direct deposit after the employer and nothing else. */
function isNamedAfter(
  tx: EnrichmentTransactionInput,
  employer: string | undefined,
): boolean {
  const [name = ""] = employer?.toLowerCase().split(/[\s,]+/) ?? [];
  return name.length > 2 && tx.merchant.toLowerCase().includes(name);
}

function isLikelyPayrollTransaction(
  tx: EnrichmentTransactionInput,
  payslips: readonly WorkdayPayslip[],
): boolean {
  return (
    payslips.some((payslip) => isNamedAfter(tx, payslip.employer)) ||
    PAYROLL_MERCHANT_PATTERN.test(tx.merchant) ||
    PAYROLL_MERCHANT_PATTERN.test(tx.originalStatement ?? "") ||
    tx.categoryType === "income"
  );
}

function findMatchingPayslip(
  tx: EnrichmentTransactionInput,
  payslips: readonly WorkdayPayslip[],
  usedPayDates: ReadonlySet<string>,
): { readonly payslip: WorkdayPayslip; readonly key: string } | undefined {
  for (const payslip of payslips) {
    const key = `${payslip.payDate}|${String(payslip.netPayCents)}`;
    if (usedPayDates.has(key)) {
      continue;
    }
    const days = daysBetween(tx.date, payslip.payDate);
    if (
      days !== undefined &&
      days <= MAX_DAYS_DIFF &&
      absCents(tx.amountCents - payslip.netPayCents) <= AMOUNT_TOLERANCE_CENTS
    ) {
      return { payslip, key };
    }
  }
  return undefined;
}

export function matchWorkdayPayslips(
  transactions: readonly EnrichmentTransactionInput[],
  payslips: readonly WorkdayPayslip[],
): VendorMatchEvidence[] {
  const eligible = transactions
    .filter(
      (tx) =>
        tx.isSplit !== true &&
        tx.amountCents > 0n &&
        isLikelyPayrollTransaction(tx, payslips),
    )
    .toSorted((a, b) => a.date.localeCompare(b.date));

  const usedPayDates = new Set<string>();
  const evidence: VendorMatchEvidence[] = [];

  for (const tx of eligible) {
    const match = findMatchingPayslip(tx, payslips, usedPayDates);
    if (match === undefined) {
      continue;
    }
    usedPayDates.add(match.key);
    evidence.push({
      transactionId: tx.id,
      vendor: "workday-payslip",
      sourceTruth: true,
      confidence: 0.99,
      note: formatPayslipNote(match.payslip),
      proposedCategory: "Paychecks",
      emailRefIds:
        match.payslip.emailId === undefined ? [] : [match.payslip.emailId],
      documentTitle: `Workday Payslip ${match.payslip.payDate}`,
    });
  }

  return evidence;
}
