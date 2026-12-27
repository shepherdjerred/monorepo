/**
 * Costco warehouse & online receipt itemization and split generation.
 * Reconciles tax and instant savings/discounts via exact bigint proration so
 * splits always sum exactly to `transaction.amountCents`.
 */

import {
  type Cents,
  absCents,
  formatCents,
  sumCents,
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
  parseMonthNameDate,
  parseUsDate,
  tryParseDollarsToCents,
} from "./utils.ts";

export type CostcoReceiptItem = {
  readonly sku?: string;
  readonly title: string;
  readonly priceCents: Cents;
  readonly discountCents: Cents; // non-positive (e.g. -300n for $3.00 instant savings)
  readonly netPriceCents: Cents;
};

export type CostcoReceipt = {
  readonly orderId: string;
  readonly source: "warehouse" | "online";
  readonly date: string; // YYYY-MM-DD
  readonly items: readonly CostcoReceiptItem[];
  readonly subtotalCents: Cents;
  readonly taxCents: Cents;
  readonly totalCents: Cents;
  readonly emailId?: string;
};

const COSTCO_FROM_PATTERN = /costco\.com/i;
const COSTCO_SUBJECT_PATTERN =
  /costco|warehouse\s+receipt|your\s+costco\.com\s+order/i;
const COSTCO_MERCHANT_PATTERN = /\bcostco\b/i;

const ORDER_ID_PATTERN =
  /(?:order|receipt|transaction)(?:[ \t]+(?:number|id))?[ \t]*[:#][ \t]*([A-Z0-9-]{5,})/i;
const TOTAL_PATTERN =
  /(?:^|\n)[ \t]*(?:order total|total charged|total):?[ \t]+\$?([\d,]+\.\d{2})/i;
const SUBTOTAL_PATTERN = /(?:^|\n)[ \t]*subtotal:?[ \t]+\$?([\d,]+\.\d{2})/i;
const TAX_PATTERN =
  /(?:^|\n)[ \t]*(?:estimated |sales )?tax:?[ \t]+\$?([\d,]+\.\d{2})/i;
const US_DATE_INLINE = /(\d{1,2}\/\d{1,2}\/\d{4})/;

const WAREHOUSE_ITEM_PATTERN =
  /^(?:[A-Z] )?(?<sku>\d{4,10}) (?<title>[^$]+?) \$?(?<price>[\d,]+\.\d{2})(?<minus>-)?(?: [A-Z])?$/;
const ONLINE_ITEM_PATTERN =
  /^(?<title>[a-z0-9][^$]{1,100}?) \$(?<price>[\d,]+\.\d{2})(?<minus>-)?$/i;
const DISCOUNT_LINE_PATTERN =
  /^(?:(?:\d+\s*\/\s*)?(?<sku>\d{4,10}) )?(?:instant savings|savings|coupon|discount) (?:-\$?(?<neg>[\d,]+\.\d{2})|\$?(?<trail>[\d,]+\.\d{2})-)$/i;

const SKIP_ITEM_LABELS = new Set([
  "subtotal",
  "tax",
  "sales tax",
  "estimated tax",
  "total",
  "order total",
  "total charged",
  "shipping",
  "shipping & handling",
  "total tax",
  "instant savings",
  "amount tendered",
  "change",
]);

const MAX_DAYS_DIFF = 5;
const MAX_AMOUNT_DIFF_CENTS = 100n;

type MutableCostcoItem = {
  sku?: string;
  title: string;
  priceCents: Cents;
  discountCents: Cents;
};

export function isCostcoEmail(email: EnrichmentEmailInput): boolean {
  return (
    COSTCO_FROM_PATTERN.test(email.fromAddress) ||
    COSTCO_SUBJECT_PATTERN.test(email.subject)
  );
}

export function isCostcoTransaction(tx: EnrichmentTransactionInput): boolean {
  return (
    COSTCO_MERCHANT_PATTERN.test(tx.merchant) ||
    COSTCO_MERCHANT_PATTERN.test(tx.originalStatement ?? "")
  );
}

function parseCostcoDate(body: string, fallbackIso: string): string {
  const monthNamed = parseMonthNameDate(body);
  if (monthNamed !== undefined) {
    return monthNamed;
  }
  const usMatch = US_DATE_INLINE.exec(body);
  if (usMatch?.[1] !== undefined) {
    const parsed = parseUsDate(usMatch[1]);
    if (parsed !== undefined) {
      return parsed;
    }
  }
  return fallbackIso;
}

function tryApplyDiscountLine(
  line: string,
  items: MutableCostcoItem[],
): boolean {
  const match = DISCOUNT_LINE_PATTERN.exec(line);
  if (match?.groups === undefined) {
    return false;
  }
  const rawAmt = match.groups["neg"] ?? match.groups["trail"];
  const discountAbs =
    rawAmt === undefined ? undefined : tryParseDollarsToCents(rawAmt);
  if (discountAbs === undefined || discountAbs <= 0n) {
    return false;
  }
  const skuRef = match.groups["sku"];
  const target =
    skuRef === undefined
      ? items.at(-1)
      : (items.findLast((item) => item.sku === skuRef) ?? items.at(-1));
  if (target !== undefined) {
    target.discountCents -= discountAbs;
  }
  return true;
}

function tryParseWarehouseItem(
  line: string,
  items: MutableCostcoItem[],
): boolean {
  const match = WAREHOUSE_ITEM_PATTERN.exec(line);
  if (match?.groups === undefined) {
    return false;
  }
  const title = (match.groups["title"] ?? "").trim();
  const priceCents = tryParseDollarsToCents(match.groups["price"] ?? "");
  if (
    priceCents === undefined ||
    priceCents <= 0n ||
    SKIP_ITEM_LABELS.has(title.toLowerCase())
  ) {
    return false;
  }
  if (match.groups["minus"] === "-") {
    const prev = items.at(-1);
    if (prev !== undefined) {
      prev.discountCents -= priceCents;
    }
    return true;
  }
  const sku = match.groups["sku"];
  items.push({
    ...(sku === undefined ? {} : { sku }),
    title,
    priceCents,
    discountCents: 0n,
  });
  return true;
}

function tryParseOnlineItem(line: string, items: MutableCostcoItem[]): void {
  const match = ONLINE_ITEM_PATTERN.exec(line);
  if (match?.groups === undefined || match.groups["minus"] === "-") {
    return;
  }
  const title = (match.groups["title"] ?? "")
    .replace(/\s+qty:?\s*\d+$/i, "")
    .replace(/:$/, "")
    .trim();
  const priceCents = tryParseDollarsToCents(match.groups["price"] ?? "");
  if (
    priceCents === undefined ||
    priceCents <= 0n ||
    SKIP_ITEM_LABELS.has(title.toLowerCase())
  ) {
    return;
  }
  items.push({ title, priceCents, discountCents: 0n });
}

function parseLineItems(body: string): CostcoReceiptItem[] {
  const mutableItems: MutableCostcoItem[] = [];

  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim().replaceAll(/[ \t]+/g, " ");
    if (line.length === 0) {
      continue;
    }
    if (tryApplyDiscountLine(line, mutableItems)) {
      continue;
    }
    if (tryParseWarehouseItem(line, mutableItems)) {
      continue;
    }
    tryParseOnlineItem(line, mutableItems);
  }

  return mutableItems.map((item) => {
    const net = item.priceCents + item.discountCents;
    return {
      ...(item.sku === undefined ? {} : { sku: item.sku }),
      title: item.title,
      priceCents: item.priceCents,
      discountCents: item.discountCents,
      netPriceCents: net > 0n ? net : 1n,
    };
  });
}

function matchCents(body: string, pattern: RegExp): Cents | undefined {
  const raw = pattern.exec(body)?.[1];
  return raw === undefined ? undefined : tryParseDollarsToCents(raw);
}

export function parseCostcoReceiptText(
  body: string,
  options?: { readonly fallbackDate?: string; readonly emailId?: string },
): CostcoReceipt | null {
  const items = parseLineItems(body);
  if (items.length === 0) {
    return null;
  }

  const itemsSum = sumCents(items.map((item) => item.netPriceCents));
  const subtotalCents = matchCents(body, SUBTOTAL_PATTERN) ?? itemsSum;
  const taxCents = matchCents(body, TAX_PATTERN) ?? 0n;
  const totalCents =
    matchCents(body, TOTAL_PATTERN) ?? subtotalCents + taxCents;

  if (totalCents <= 0n) {
    return null;
  }

  const date = parseCostcoDate(body, options?.fallbackDate ?? "");
  const orderId =
    ORDER_ID_PATTERN.exec(body)?.[1] ?? options?.emailId ?? `costco-${date}`;
  const source: "warehouse" | "online" = /warehouse/i.test(body)
    ? "warehouse"
    : "online";

  return {
    orderId,
    source,
    date,
    items,
    subtotalCents,
    taxCents,
    totalCents,
    ...(options?.emailId === undefined ? {} : { emailId: options.emailId }),
  };
}

export function parseCostcoEmail(
  email: EnrichmentEmailInput,
): CostcoReceipt | null {
  if (!isCostcoEmail(email)) {
    return null;
  }
  return parseCostcoReceiptText(extractEmailBody(email), {
    fallbackDate: emailDateIso(email),
    emailId: email.id,
  });
}

export function buildCostcoSplits(
  transactionAmountCents: Cents,
  receipt: CostcoReceipt,
): EnrichmentSplitProposal[] {
  return allocateSignedSplits(
    transactionAmountCents,
    receipt.items.map((item) => ({
      label: item.title,
      weightCents: item.netPriceCents,
      ...(item.discountCents < 0n
        ? {
            note: `List ${formatCents(item.priceCents)}, savings ${formatCents(item.discountCents)}`,
          }
        : {}),
    })),
  );
}

function findBestCostcoReceipt(
  tx: EnrichmentTransactionInput,
  receipts: readonly CostcoReceipt[],
  usedReceipts: ReadonlySet<string>,
): { readonly receipt: CostcoReceipt; readonly diff: Cents } | undefined {
  const txAbs = absCents(tx.amountCents);
  let best:
    | {
        readonly receipt: CostcoReceipt;
        readonly days: number;
        readonly diff: Cents;
      }
    | undefined;

  for (const receipt of receipts) {
    if (usedReceipts.has(receipt.orderId)) {
      continue;
    }
    const days = daysBetween(tx.date, receipt.date);
    if (days === undefined || days > MAX_DAYS_DIFF) {
      continue;
    }
    const diff = absCents(txAbs - receipt.totalCents);
    if (diff > MAX_AMOUNT_DIFF_CENTS) {
      continue;
    }
    const isCloser =
      best === undefined ||
      diff < best.diff ||
      (diff === best.diff && days < best.days);
    if (isCloser) {
      best = { receipt, days, diff };
    }
  }

  return best === undefined
    ? undefined
    : { receipt: best.receipt, diff: best.diff };
}

export function matchCostcoTransactions(
  transactions: readonly EnrichmentTransactionInput[],
  receipts: readonly CostcoReceipt[],
): VendorMatchEvidence[] {
  const eligible = transactions
    .filter((tx) => tx.isSplit !== true && isCostcoTransaction(tx))
    .toSorted((a, b) => a.date.localeCompare(b.date));

  const usedReceipts = new Set<string>();
  const evidence: VendorMatchEvidence[] = [];

  for (const tx of eligible) {
    const match = findBestCostcoReceipt(tx, receipts, usedReceipts);
    if (match === undefined) {
      continue;
    }

    const { receipt, diff } = match;
    usedReceipts.add(receipt.orderId);
    const splits = buildCostcoSplits(tx.amountCents, receipt);
    const itemSummary = receipt.items
      .map((item) => `${item.title} (${formatCents(item.netPriceCents)})`)
      .join(", ");

    evidence.push({
      transactionId: tx.id,
      vendor: "costco",
      sourceTruth: true,
      confidence: diff === 0n ? 0.99 : 0.94,
      note: `${NOTE_PREFIX}Costco ${receipt.source} #${receipt.orderId}: ${itemSummary}`,
      proposedMerchant: "Costco",
      splits,
      receiptItems: receipt.items.map((item) => ({
        title: item.title,
        amountCents: item.netPriceCents,
      })),
      emailRefIds: receipt.emailId === undefined ? [] : [receipt.emailId],
      documentTitle: `Costco Receipt #${receipt.orderId}`,
    });
  }

  return evidence;
}
