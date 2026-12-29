/**
 * USAA Auto & Property Insurance statement parser and policy-line split
 * allocator (auto vs. renters/property), using exact bigint arithmetic.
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
  allocateSignedSplits,
  daysBetween,
  emailDateIso,
  extractEmailBody,
  monthAbbrevToNumber,
  parseUsDate,
  tryParseDollarsToCents,
} from "./utils.ts";

export type UsaaStatement = {
  readonly statementDate: string; // YYYY-MM-DD
  readonly draftDate: string; // YYYY-MM-DD
  readonly totalAmountCents: Cents;
  readonly autoAmountCents: Cents;
  readonly rentersAmountCents: Cents;
  readonly emailId?: string;
};

const USAA_FROM_PATTERN = /usaa\.com/i;
const USAA_SUBJECT_PATTERN = /usaa|auto\s+and\s+property\s+insurance/i;
const USAA_MERCHANT_PATTERN = /\busaa\b/i;

const STATEMENT_DATE_PATTERN = /Statement\s+Date:\s*(\d{1,2}\/\d{1,2}\/\d{4})/i;
const DRAFT_LINE_PATTERN =
  /Draft\s+Amount\s+on\s+([a-z]{3})\.?\s+(\d{1,2})(?:\s*(?:st|nd|rd|th))?\s+\$?([\d,]+\.\d{2})/i;
const AUTO_POLICY_PATTERN =
  /(?:WA\s+)?Auto(?:\s+Insurance)?(?:\s+\d+)?\s+(?:\d{2}\/\d{2}\/\d{2}\s+to\s+\d{2}\/\d{2}\/\d{2}\s+[\d,]+\.\d{2}\s+)?\$?([\d,]+\.\d{2})/i;
const RENTERS_POLICY_PATTERN =
  /(?:WA\s+)?(?:Renters|Property|Homeowners)\s+Insurance(?:\s+\d+)?\s+(?:\d{2}\/\d{2}\/\d{2}\s+to\s+\d{2}\/\d{2}\/\d{2}\s+[\d,]+\.\d{2}\s+)?\$?([\d,]+\.\d{2})/i;

const MAX_DAYS_DIFF = 3;
const AMOUNT_TOLERANCE_CENTS = 2n;

export function isUsaaEmail(email: EnrichmentEmailInput): boolean {
  return (
    USAA_FROM_PATTERN.test(email.fromAddress) ||
    USAA_SUBJECT_PATTERN.test(email.subject)
  );
}

export function isUsaaTransaction(tx: EnrichmentTransactionInput): boolean {
  return (
    USAA_MERCHANT_PATTERN.test(tx.merchant) ||
    USAA_MERCHANT_PATTERN.test(tx.originalStatement ?? "")
  );
}

function resolveDraftDate(
  monthAbbr: string,
  dayRaw: string,
  statementDate: string,
): string | undefined {
  const monthNum = monthAbbrevToNumber(monthAbbr);
  if (monthNum === undefined) {
    return undefined;
  }
  const stmtYear = Number.parseInt(statementDate.slice(0, 4), 10);
  const stmtMonth = Number.parseInt(statementDate.slice(5, 7), 10);
  const draftMonth = Number.parseInt(monthNum, 10);
  if (Number.isNaN(stmtYear) || Number.isNaN(stmtMonth)) {
    return undefined;
  }
  const year = draftMonth < stmtMonth ? stmtYear + 1 : stmtYear;
  return `${String(year)}-${monthNum}-${dayRaw.padStart(2, "0")}`;
}

function extractCents(text: string, pattern: RegExp): Cents | undefined {
  const match = pattern.exec(text);
  return match?.[1] === undefined
    ? undefined
    : tryParseDollarsToCents(match[1]);
}

function extractStatementDate(
  text: string,
  fallbackDate: string | undefined,
): string | undefined {
  const match = STATEMENT_DATE_PATTERN.exec(text);
  const parsed = match?.[1] === undefined ? undefined : parseUsDate(match[1]);
  const resolved = parsed ?? fallbackDate;
  return resolved !== undefined && resolved.length > 0 ? resolved : undefined;
}

export function parseUsaaStatementText(
  text: string,
  options?: { readonly fallbackDate?: string; readonly emailId?: string },
): UsaaStatement | null {
  const statementDate = extractStatementDate(text, options?.fallbackDate);
  const autoAmountCents = extractCents(text, AUTO_POLICY_PATTERN);
  const rentersAmountCents = extractCents(text, RENTERS_POLICY_PATTERN);

  if (
    statementDate === undefined ||
    autoAmountCents === undefined ||
    rentersAmountCents === undefined
  ) {
    return null;
  }

  const draftMatch = DRAFT_LINE_PATTERN.exec(text);
  const draftDate =
    draftMatch?.[1] !== undefined && draftMatch[2] !== undefined
      ? resolveDraftDate(draftMatch[1], draftMatch[2], statementDate)
      : statementDate;
  if (draftDate === undefined) {
    return null;
  }

  const draftCents =
    draftMatch?.[3] === undefined
      ? undefined
      : tryParseDollarsToCents(draftMatch[3]);
  const totalAmountCents = draftCents ?? autoAmountCents + rentersAmountCents;
  if (totalAmountCents <= 0n) {
    return null;
  }

  return {
    statementDate,
    draftDate,
    totalAmountCents,
    autoAmountCents,
    rentersAmountCents,
    ...(options?.emailId === undefined ? {} : { emailId: options.emailId }),
  };
}

export function parseUsaaEmail(
  email: EnrichmentEmailInput,
): UsaaStatement | null {
  if (!isUsaaEmail(email)) {
    return null;
  }
  return parseUsaaStatementText(extractEmailBody(email), {
    fallbackDate: emailDateIso(email),
    emailId: email.id,
  });
}

export function buildUsaaSplits(
  transactionAmountCents: Cents,
  statement: UsaaStatement,
): EnrichmentSplitProposal[] {
  return allocateSignedSplits(transactionAmountCents, [
    {
      label: "USAA Auto Insurance",
      weightCents: statement.autoAmountCents,
      category: "Auto Insurance",
    },
    {
      label: "USAA Renters / Property Insurance",
      weightCents: statement.rentersAmountCents,
      category: "Renters Insurance",
    },
  ]);
}

export function matchUsaaTransactions(
  transactions: readonly EnrichmentTransactionInput[],
  statements: readonly UsaaStatement[],
): VendorMatchEvidence[] {
  const eligible = transactions
    .filter((tx) => tx.isSplit !== true && isUsaaTransaction(tx))
    .toSorted((a, b) => a.date.localeCompare(b.date));

  const usedStatements = new Set<string>();
  const evidence: VendorMatchEvidence[] = [];

  for (const tx of eligible) {
    const txAbs = absCents(tx.amountCents);
    for (const statement of statements) {
      const key = `${statement.draftDate}|${String(statement.totalAmountCents)}`;
      if (usedStatements.has(key)) {
        continue;
      }
      const days = daysBetween(tx.date, statement.draftDate);
      if (days === undefined || days > MAX_DAYS_DIFF) {
        continue;
      }
      if (
        absCents(txAbs - statement.totalAmountCents) > AMOUNT_TOLERANCE_CENTS
      ) {
        continue;
      }

      usedStatements.add(key);
      const splits = buildUsaaSplits(tx.amountCents, statement);
      evidence.push({
        transactionId: tx.id,
        vendor: "usaa",
        sourceTruth: true,
        confidence: 0.99,
        note: `${NOTE_PREFIX}USAA Insurance (draft ${statement.draftDate}): Auto ${formatCents(statement.autoAmountCents)}, Renters/Property ${formatCents(statement.rentersAmountCents)}`,
        proposedMerchant: "USAA Insurance",
        proposedCategory: "Insurance",
        splits,
        emailRefIds: statement.emailId === undefined ? [] : [statement.emailId],
        documentTitle: `USAA Statement ${statement.statementDate}`,
      });
      break;
    }
  }

  return evidence;
}
