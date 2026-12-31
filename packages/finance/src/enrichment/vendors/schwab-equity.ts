/**
 * Charles Schwab RSU vest / release confirmation parser (both email text and
 * Equity Award Center CSV export) and transaction matcher.
 */

import {
  type Cents,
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
  emailDateIso,
  extractEmailBody,
  parseCsvRows,
  parseMonthNameDate,
  parseUsDate,
  tryParseDollarsToCents,
  isFromDomain,
} from "./utils.ts";

export type SchwabRsuVest = {
  readonly vestDate: string; // YYYY-MM-DD
  readonly symbol: string;
  readonly grantId: string;
  readonly sharesVested: number;
  readonly fmvCents: Cents;
  readonly grossValueCents: Cents;
  readonly sharesWithheld: number;
  readonly netShares: number;
  readonly taxesWithheldCents: Cents;
  readonly emailId?: string;
};

const SCHWAB_SUBJECT_PATTERN =
  /rsu|restricted\s+stock|equity\s+award|vest|release\s+confirmation/i;
const SCHWAB_MERCHANT_PATTERN =
  /\b(?:schwab|rsu|restricted\s+stock|stock\s+plan|equity\s+award)\b/i;

const GRANT_ID_PATTERN =
  /(?:Grant|Award)(?: ID| Number| #)?:[ \t]*([A-Z0-9-]{3,})/i;
const SYMBOL_PATTERN = /(?:Symbol|Ticker):[ \t]*([A-Z]{1,5})\b/i;
const VEST_DATE_PATTERN =
  /(?:Vest|Release|Lapse) Date:[ \t]*(\d{1,2}\/\d{1,2}\/\d{4}|[a-z]{3,9}\.? \d{1,2},? \d{4}|\d{4}-\d{2}-\d{2})/i;
const SHARES_VESTED_PATTERN =
  /(?:Shares (?:Vested|Released|Lapsed)|Quantity Vested):[ \t]*([\d,]+(?:\.\d+)?)/i;
const FMV_PATTERN =
  /(?:Fair Market Value|FMV|Vest Price):[ \t]*\$?([\d,]+\.\d{2})/i;
const SHARES_WITHHELD_PATTERN =
  /(?:Shares Withheld(?: for Tax(?:es)?)?|Tax Withholding Shares):[ \t]*([\d,]+(?:\.\d+)?)/i;
const NET_SHARES_PATTERN =
  /Net Shares(?: (?:Deposited|Delivered|Released))?:[ \t]*([\d,]+(?:\.\d+)?)/i;
const TAXES_WITHHELD_PATTERN =
  /(?:Total Taxes? Withheld|Tax(?:es)? Withheld):[ \t]*\$?([\d,]+\.\d{2})/i;

const MAX_DAYS_DIFF = 5;

export function isSchwabEquityEmail(email: EnrichmentEmailInput): boolean {
  return (
    isFromDomain(email.fromAddress, "schwab.com") &&
    SCHWAB_SUBJECT_PATTERN.test(email.subject)
  );
}

export function isSchwabEquityTransaction(
  tx: EnrichmentTransactionInput,
): boolean {
  return (
    SCHWAB_MERCHANT_PATTERN.test(tx.merchant) ||
    SCHWAB_MERCHANT_PATTERN.test(tx.originalStatement ?? "") ||
    SCHWAB_MERCHANT_PATTERN.test(tx.accountName)
  );
}

function parseNumber(raw: string | undefined): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const cleaned = raw.replaceAll(",", "").replaceAll("$", "").trim();
  if (cleaned.length === 0) {
    return undefined;
  }
  const num = Number.parseFloat(cleaned);
  return Number.isFinite(num) ? num : undefined;
}

function parseFlexibleDate(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return trimmed;
  }
  return parseUsDate(trimmed) ?? parseMonthNameDate(trimmed);
}

function computeGrossCents(sharesVested: number, fmvCents: Cents): Cents {
  const milliShares = BigInt(Math.round(sharesVested * 1000));
  return (milliShares * fmvCents + 500n) / 1000n;
}

function defaultNetShares(
  sharesVested: number,
  sharesWithheld: number,
): number {
  return Math.max(0, Number((sharesVested - sharesWithheld).toFixed(4)));
}

function parseVestTaxDetails(
  text: string,
  sharesVested: number,
  fmvCents: Cents,
): {
  readonly sharesWithheld: number;
  readonly netShares: number;
  readonly taxesWithheldCents: Cents;
} {
  const sharesWithheld =
    parseNumber(SHARES_WITHHELD_PATTERN.exec(text)?.[1]) ?? 0;
  const netShares =
    parseNumber(NET_SHARES_PATTERN.exec(text)?.[1]) ??
    defaultNetShares(sharesVested, sharesWithheld);
  const taxesWithheldCents =
    tryParseDollarsToCents(TAXES_WITHHELD_PATTERN.exec(text)?.[1] ?? "") ??
    computeGrossCents(sharesWithheld, fmvCents);
  return { sharesWithheld, netShares, taxesWithheldCents };
}

function captureFirst(pattern: RegExp, text: string): string | undefined {
  return pattern.exec(text)?.[1];
}

export function parseSchwabVestText(
  text: string,
  options?: { readonly fallbackDate?: string; readonly emailId?: string },
): SchwabRsuVest | null {
  const sharesVested = parseNumber(captureFirst(SHARES_VESTED_PATTERN, text));
  const fmvCents = tryParseDollarsToCents(
    captureFirst(FMV_PATTERN, text) ?? "",
  );

  if (
    fmvCents === undefined ||
    sharesVested === undefined ||
    sharesVested <= 0
  ) {
    return null;
  }

  const vestDate =
    parseFlexibleDate(captureFirst(VEST_DATE_PATTERN, text)) ??
    options?.fallbackDate ??
    "";
  if (vestDate.length === 0) {
    return null;
  }

  const taxDetails = parseVestTaxDetails(text, sharesVested, fmvCents);
  const emailId = options?.emailId;
  return {
    vestDate,
    symbol: captureFirst(SYMBOL_PATTERN, text) ?? "RSU",
    grantId: captureFirst(GRANT_ID_PATTERN, text) ?? "UNKNOWN",
    sharesVested,
    fmvCents,
    grossValueCents: computeGrossCents(sharesVested, fmvCents),
    ...taxDetails,
    ...(emailId === undefined ? {} : { emailId }),
  };
}

export function parseSchwabEquityEmail(
  email: EnrichmentEmailInput,
): SchwabRsuVest | null {
  if (!isSchwabEquityEmail(email)) {
    return null;
  }
  return parseSchwabVestText(extractEmailBody(email), {
    fallbackDate: emailDateIso(email),
    emailId: email.id,
  });
}

type CsvParentRow = {
  readonly vestDate: string;
  readonly symbol: string;
  readonly sharesVested: number;
};

function parseCsvParentRow(
  fields: readonly string[],
): CsvParentRow | undefined {
  const vestDate = parseUsDate(fields[0] ?? "");
  if (vestDate === undefined || (fields[1] ?? "").trim() !== "Lapse") {
    return undefined;
  }
  const qty = parseNumber(fields[4]);
  if (qty === undefined || qty <= 0) {
    return undefined;
  }
  return {
    vestDate,
    symbol: (fields[2] ?? "").trim() || "RSU",
    sharesVested: qty,
  };
}

function parseCsvAwardDetail(
  fields: readonly string[],
  parent: CsvParentRow,
): SchwabRsuVest | undefined {
  const fmvCents = tryParseDollarsToCents(fields[10] ?? "");
  if (fmvCents === undefined) {
    return undefined;
  }
  const sharesWithheld = parseNumber(fields[12]) ?? 0;
  const netShares =
    parseNumber(fields[13]) ??
    defaultNetShares(parent.sharesVested, sharesWithheld);
  const taxesWithheldCents =
    tryParseDollarsToCents(fields[14] ?? "") ??
    computeGrossCents(sharesWithheld, fmvCents);

  return {
    vestDate: parent.vestDate,
    symbol: parent.symbol,
    grantId: (fields[9] ?? "").trim() || "UNKNOWN",
    sharesVested: parent.sharesVested,
    fmvCents,
    grossValueCents: computeGrossCents(parent.sharesVested, fmvCents),
    sharesWithheld,
    netShares,
    taxesWithheldCents,
  };
}

/**
 * Parses Schwab Equity Award Center CSV exports (interleaved `Lapse` parent
 * row followed by its award detail row).
 */
export function parseSchwabEquityCsv(text: string): SchwabRsuVest[] {
  const vests: SchwabRsuVest[] = [];
  let parent: CsvParentRow | undefined;

  for (const fields of parseCsvRows(text)) {
    const first = (fields[0] ?? "").trim();
    if (first === "Date") {
      continue;
    }
    if (parseUsDate(first) !== undefined) {
      parent = parseCsvParentRow(fields);
      continue;
    }
    if (parent === undefined) {
      continue;
    }
    const vest = parseCsvAwardDetail(fields, parent);
    if (vest !== undefined) {
      vests.push(vest);
    }
    parent = undefined;
  }

  return vests.toSorted((a, b) => a.vestDate.localeCompare(b.vestDate));
}

export function matchSchwabVestTransactions(
  transactions: readonly EnrichmentTransactionInput[],
  vests: readonly SchwabRsuVest[],
): VendorMatchEvidence[] {
  const eligible = transactions
    .filter(
      (tx) =>
        // Shares arrive without cash; money near a vest is a sale or transfer.
        tx.amountCents === 0n &&
        tx.isSplit !== true &&
        isSchwabEquityTransaction(tx),
    )
    .toSorted((a, b) => a.date.localeCompare(b.date));

  const evidence: VendorMatchEvidence[] = [];

  for (const tx of eligible) {
    const matching = vests.filter((vest) => {
      const days = daysBetween(tx.date, vest.vestDate);
      return days !== undefined && days <= MAX_DAYS_DIFF;
    });
    const primary = matching[0];
    if (primary === undefined) {
      continue;
    }

    const totalShares = matching.reduce((sum, v) => sum + v.sharesVested, 0);
    const totalWithheld = matching.reduce(
      (sum, v) => sum + v.sharesWithheld,
      0,
    );
    const totalNet = matching.reduce((sum, v) => sum + v.netShares, 0);
    const totalGross = matching.reduce((sum, v) => sum + v.grossValueCents, 0n);
    const totalTax = matching.reduce(
      (sum, v) => sum + v.taxesWithheldCents,
      0n,
    );
    const grants = matching.map((v) => v.grantId).join(", ");
    const emailRefIds: string[] = [];
    for (const v of matching) {
      if (v.emailId !== undefined) {
        emailRefIds.push(v.emailId);
      }
    }

    evidence.push({
      transactionId: tx.id,
      vendor: "schwab-equity",
      sourceTruth: true,
      confidence: 0.99,
      note: `${NOTE_PREFIX}Schwab RSU Vest (${primary.symbol}, grant ${grants}): ${String(totalShares)} vested @ ${formatCents(primary.fmvCents)} = ${formatCents(totalGross)} gross | ${String(totalWithheld)} withheld (${formatCents(totalTax)} tax) | ${String(totalNet)} net shares`,
      proposedMerchant: "Charles Schwab RSU",
      emailRefIds,
      documentTitle: `Schwab RSU Vest ${primary.vestDate} (${primary.symbol})`,
    });
  }

  return evidence;
}
