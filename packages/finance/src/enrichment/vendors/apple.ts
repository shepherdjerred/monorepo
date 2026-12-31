/**
 * Apple App Store / iCloud / Apple One receipt email parser and matcher.
 * Supports all three Apple receipt layouts (colon-labelled plain text, flat
 * single-line HTML-stripped text, and subscription-renewal Subtotal + Tax).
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
  extractEmailBody,
  parseMonthNameDate,
  signedDaysBetween,
  tryParseDollarsToCents,
  isFromDomain,
} from "./utils.ts";

export type AppleReceiptItem = {
  readonly title: string;
  readonly priceCents: Cents;
  readonly isSubscription: boolean;
};

export type AppleReceipt = {
  readonly orderId: string;
  readonly date: string; // YYYY-MM-DD (empty if unparseable, fails closed)
  readonly totalCents: Cents;
  readonly items: readonly AppleReceiptItem[];
  readonly emailId?: string;
};

const APPLE_SUBJECT_PATTERN = /your receipt from apple|apple\.com\/bill/i;
const APPLE_MERCHANT_PATTERN =
  /\bapple(?:\.com\/bill|\s+services|\s+store|\s+one|\s+icloud)?\b/i;

const ORDER_ID_PATTERN = /ORDER\s+ID:?\s*([A-Z0-9]{6,})/i;
const LABELLED_DATE_PATTERN = /\bDATE:?\s+([a-z]{3,9}\.?\s+\d{1,2},\s+\d{4})/i;
const RECEIPT_DATE_PATTERN = /\bReceipt\s+([a-z]{3,9}\s+\d{1,2},\s+\d{4})/i;
const LABELLED_TOTAL_PATTERN = /\bTOTAL:?\s*\$?([\d,]+\.\d{2})/i;
const SUBTOTAL_PATTERN = /\bSubtotal:?\s*\$?([\d,]+\.\d{2})/i;
const TAX_PATTERN = /\bTax:?\s*\$?([\d,]+\.\d{2})/i;

const ITEM_REGION_END = /\bSubtotal\b|\bBilling and Payment\b|\bTOTAL\b/i;
/** The label alone on its line, so an item titled "Subtotal ..." stays. */
const LINE_ITEMS_END =
  /^[ \t]*(?:Subtotal|Billing and Payment):?(?:[ \t]*\$?[\d,]+\.\d{2})?[ \t]*\r?$/im;
const ITEM_REGION_START = /DOCUMENT\s+NO\.?:?\s*\d+|APPLE\s+ACCOUNT:?\s*\S+/gi;
const PRICE_GLOBAL = /\$(\d+(?:,\d{3})*\.\d{2})/g;
const FIRST_PRICE = /\$\d+(?:,\d{3})*\.\d{2}/;
const TITLE_END =
  /\s+(?:Renews\b|In-App Purchase\b|Report a Problem\b|(?:iOS\s+)?App\s+(?!Store\b)\S)/i;
const SECTION_LABEL = /^(?:App|Mac App|iTunes|Apple|Book)\s*Store\s+/i;
const SUBSCRIPTION_MARKER =
  /\b(?:subscription|renews|monthly|yearly|annual)\b|\((?:Monthly|Yearly|Annual)\)/i;
const SUMMARY_SUFFIX = /\b(?:subtotal|total|tax):?$/i;

const SKIP_TITLES = new Set(["tax", "subtotal", "total", "total:"]);

const MAX_POSTING_DELAY_DAYS = 7;
const MAX_RECEIPT_LEAD_DAYS = 1;
const AMOUNT_TOLERANCE_CENTS = 1n;

export function isAppleEmail(email: EnrichmentEmailInput): boolean {
  return (
    isFromDomain(email.fromAddress, "apple.com") &&
    APPLE_SUBJECT_PATTERN.test(email.subject)
  );
}

export function isAppleTransaction(tx: EnrichmentTransactionInput): boolean {
  return (
    APPLE_MERCHANT_PATTERN.test(tx.merchant) ||
    APPLE_MERCHANT_PATTERN.test(tx.originalStatement ?? "")
  );
}

function parseReceiptDate(body: string): string {
  const labelled = LABELLED_DATE_PATTERN.exec(body);
  if (labelled?.[1] !== undefined) {
    return parseMonthNameDate(labelled[1]) ?? "";
  }
  const printed = RECEIPT_DATE_PATTERN.exec(body);
  if (printed?.[1] !== undefined) {
    return parseMonthNameDate(printed[1]) ?? "";
  }
  return "";
}

function parseReceiptTotalCents(body: string): Cents {
  const labelled = LABELLED_TOTAL_PATTERN.exec(body);
  if (labelled?.[1] !== undefined) {
    return tryParseDollarsToCents(labelled[1]) ?? 0n;
  }
  const subtotal = SUBTOTAL_PATTERN.exec(body);
  if (subtotal?.[1] === undefined) {
    return 0n;
  }
  const subCents = tryParseDollarsToCents(subtotal[1]) ?? 0n;
  const tax = TAX_PATTERN.exec(body);
  const taxCents =
    tax?.[1] === undefined ? 0n : (tryParseDollarsToCents(tax[1]) ?? 0n);
  return subCents + taxCents;
}

function isValidItemTitle(title: string): boolean {
  return (
    title.length > 0 &&
    !title.includes("$") &&
    !SKIP_TITLES.has(title.toLowerCase()) &&
    !SUMMARY_SUFFIX.test(title)
  );
}

function parseLineItems(body: string): AppleReceiptItem[] {
  const items: AppleReceiptItem[] = [];
  // Payment details follow the items and look just like them.
  const end = LINE_ITEMS_END.exec(body);
  const lines = body.slice(0, end?.index ?? body.length).split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const line = (lines[i] ?? "").trim();
    const match = /^(.+\S)\s+\$(\d+(?:,\d{3})*\.\d{2})\s*$/.exec(line);
    if (match === null) {
      continue;
    }
    const title = (match[1] ?? "").trim();
    const priceCents = tryParseDollarsToCents(match[2] ?? "");
    if (
      priceCents === undefined ||
      priceCents <= 0n ||
      !isValidItemTitle(title)
    ) {
      continue;
    }

    const following = `${lines[i + 1] ?? ""} ${lines[i + 2] ?? ""}`;
    items.push({
      title,
      priceCents,
      isSubscription: SUBSCRIPTION_MARKER.test(`${title} ${following}`),
    });
  }

  return items;
}

function parseFlatItems(body: string): AppleReceiptItem[] {
  const end = ITEM_REGION_END.exec(body);
  const head = body.slice(0, end?.index ?? body.length);
  const firstPriceIdx = FIRST_PRICE.exec(head)?.index ?? head.length;

  let start = 0;
  for (const marker of head.matchAll(ITEM_REGION_START)) {
    const markerEnd = marker.index + marker[0].length;
    if (markerEnd <= firstPriceIdx) {
      start = markerEnd;
    }
  }

  const region = head.slice(start);
  const items: AppleReceiptItem[] = [];
  let cursor = 0;

  for (const match of region.matchAll(PRICE_GLOBAL)) {
    const segment = region.slice(cursor, match.index);
    cursor = match.index + match[0].length;

    const priceCents = tryParseDollarsToCents(match[1] ?? "");
    const title = (segment.split(TITLE_END)[0] ?? "")
      .replaceAll(/\s+/g, " ")
      .trim()
      .replace(SECTION_LABEL, "")
      .trim();

    if (
      priceCents === undefined ||
      priceCents <= 0n ||
      title.length === 0 ||
      SKIP_TITLES.has(title.toLowerCase())
    ) {
      continue;
    }

    items.push({
      title,
      priceCents,
      isSubscription: SUBSCRIPTION_MARKER.test(segment),
    });
  }

  return items;
}

export function parseAppleReceiptText(
  body: string,
  options?: { readonly emailId?: string },
): AppleReceipt | null {
  const orderMatch = ORDER_ID_PATTERN.exec(body);
  if (orderMatch?.[1] === undefined) {
    return null;
  }

  const lineItems = parseLineItems(body);
  const items = lineItems.length > 0 ? lineItems : parseFlatItems(body);

  return {
    orderId: orderMatch[1],
    date: parseReceiptDate(body),
    totalCents: parseReceiptTotalCents(body),
    items,
    ...(options?.emailId === undefined ? {} : { emailId: options.emailId }),
  };
}

export function parseAppleEmail(
  email: EnrichmentEmailInput,
): AppleReceipt | null {
  if (!isAppleEmail(email)) {
    return null;
  }
  return parseAppleReceiptText(extractEmailBody(email), { emailId: email.id });
}

export function buildAppleSplits(
  transactionAmountCents: Cents,
  receipt: AppleReceipt,
): EnrichmentSplitProposal[] {
  if (receipt.items.length <= 1) {
    return [];
  }
  return allocateSignedSplits(
    transactionAmountCents,
    receipt.items.map((item) => ({
      label: item.title,
      weightCents: item.priceCents,
      category: item.isSubscription ? "Subscriptions" : "Software & Apps",
    })),
  );
}

function findBestAppleReceipt(
  tx: EnrichmentTransactionInput,
  receipts: readonly AppleReceipt[],
  usedOrderIds: ReadonlySet<string>,
): AppleReceipt | undefined {
  const txAbs = absCents(tx.amountCents);
  let best:
    | { readonly receipt: AppleReceipt; readonly delay: number }
    | undefined;

  for (const receipt of receipts) {
    if (usedOrderIds.has(receipt.orderId) || receipt.date.length === 0) {
      continue;
    }
    const delay = signedDaysBetween(receipt.date, tx.date);
    if (
      delay === undefined ||
      delay > MAX_POSTING_DELAY_DAYS ||
      delay < -MAX_RECEIPT_LEAD_DAYS
    ) {
      continue;
    }
    if (absCents(txAbs - receipt.totalCents) > AMOUNT_TOLERANCE_CENTS) {
      continue;
    }
    if (best === undefined || Math.abs(delay) < Math.abs(best.delay)) {
      best = { receipt, delay };
    }
  }

  return best?.receipt;
}

function buildAppleEvidence(
  tx: EnrichmentTransactionInput,
  receipt: AppleReceipt,
): VendorMatchEvidence {
  const splits = buildAppleSplits(tx.amountCents, receipt);
  const summary =
    receipt.items.length > 0
      ? receipt.items
          .map(
            (item) =>
              `${item.title}${item.isSubscription ? " [sub]" : ""} (${formatCents(item.priceCents)})`,
          )
          .join(", ")
      : `Total ${formatCents(receipt.totalCents)}`;

  const allSubscriptions =
    receipt.items.length > 0 &&
    receipt.items.every((item) => item.isSubscription);

  return {
    transactionId: tx.id,
    vendor: "apple",
    sourceTruth: true,
    confidence: 0.99,
    note: `${NOTE_PREFIX}Apple #${receipt.orderId}: ${summary}`,
    proposedMerchant: "Apple",
    ...(allSubscriptions ? { proposedCategory: "Subscriptions" } : {}),
    ...(splits.length > 0 ? { splits } : {}),
    receiptItems: receipt.items.map((item) => ({
      title: item.title,
      amountCents: item.priceCents,
      isSubscription: item.isSubscription,
    })),
    emailRefIds: receipt.emailId === undefined ? [] : [receipt.emailId],
    documentTitle: `Apple Receipt #${receipt.orderId}`,
  };
}

export function matchAppleTransactions(
  transactions: readonly EnrichmentTransactionInput[],
  receipts: readonly AppleReceipt[],
): VendorMatchEvidence[] {
  const eligible = transactions
    .filter((tx) => tx.isSplit !== true && isAppleTransaction(tx))
    .toSorted((a, b) => a.date.localeCompare(b.date));

  const usedOrderIds = new Set<string>();
  const evidence: VendorMatchEvidence[] = [];

  for (const tx of eligible) {
    const receipt = findBestAppleReceipt(tx, receipts, usedOrderIds);
    if (receipt === undefined) {
      continue;
    }
    usedOrderIds.add(receipt.orderId);
    evidence.push(buildAppleEvidence(tx, receipt));
  }

  return evidence;
}
