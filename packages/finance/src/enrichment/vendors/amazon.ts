/**
 * Amazon order confirmation & shipment email itemization, best-first charge
 * matching, partial-shipment subset attribution (WA sales tax band), and exact
 * multi-item split allocation.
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
  AMAZON_AMOUNT_TOLERANCE_CENTS,
  type AmazonChargeSlot,
  type AmazonOrder,
  type AmazonOrderItem,
  buildAmazonChargePairings,
  buildAmazonFallbackPairings,
} from "./amazon-matching.ts";
import {
  allocateSignedSplits,
  emailDateIso,
  extractEmailBody,
  parseMonthNameDate,
  tryParseDollarsToCents,
} from "./utils.ts";

const AMAZON_FROM_PATTERN = /amazon\.com/i;
const AMAZON_SUBJECT_PATTERN =
  /your amazon\.com order|has shipped|ordered:|order confirmation|shipment/i;
const AMAZON_MERCHANT_PATTERN = /\b(?:amazon|amzn)\b/i;

const ORDER_ID_PATTERN = /\b(\d{3}-\d{7}-\d{7})\b/;
const ORDER_TOTAL_PATTERN =
  /(?:order total|grand total|shipment total|total for this order):?[ \t]+\$?([\d,]+\.\d{2})/i;
const ITEM_LINE_PATTERN =
  /^(?:(?<qty>\d+)\s*x\s+)?(?<title>[a-z0-9][^\n$]{2,120}?)[ \t]+(?:[-—|][ \t]+)?\$(?<price>[\d,]+\.\d{2})$/i;

const SKIP_TITLES = new Set([
  "subtotal",
  "item(s) subtotal",
  "items subtotal",
  "shipping & handling",
  "shipping",
  "estimated tax to be collected",
  "estimated tax",
  "tax",
  "total before tax",
  "grand total",
  "order total",
  "shipment total",
  "promotion applied",
  "gift card amount",
]);

// WA sales tax band used to attribute a partial-shipment charge to the item
// subset it covers: sum <= charge <= sum * 1.115 (in integer thousandths).
const MAX_TAX_RATIO_THOUSANDTHS = 1115n;

export function isAmazonEmail(email: EnrichmentEmailInput): boolean {
  return (
    AMAZON_FROM_PATTERN.test(email.fromAddress) ||
    AMAZON_SUBJECT_PATTERN.test(email.subject)
  );
}

export function isAmazonTransaction(tx: EnrichmentTransactionInput): boolean {
  return (
    AMAZON_MERCHANT_PATTERN.test(tx.merchant) ||
    AMAZON_MERCHANT_PATTERN.test(tx.originalStatement ?? "")
  );
}

function parseAmazonItems(body: string): AmazonOrderItem[] {
  const items: AmazonOrderItem[] = [];
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) {
      continue;
    }
    const match = ITEM_LINE_PATTERN.exec(line);
    if (match?.groups === undefined) {
      continue;
    }
    const title = (match.groups["title"] ?? "").replace(/[:\s-]+$/, "").trim();
    const rawPrice = match.groups["price"] ?? "";
    const qtyRaw = match.groups["qty"];
    const quantity = qtyRaw === undefined ? 1 : Number.parseInt(qtyRaw, 10);
    const priceCents = tryParseDollarsToCents(rawPrice);

    if (
      priceCents === undefined ||
      priceCents <= 0n ||
      title.length === 0 ||
      SKIP_TITLES.has(title.toLowerCase())
    ) {
      continue;
    }
    items.push({ title, priceCents, quantity: Math.max(1, quantity) });
  }
  return items;
}

export function parseAmazonEmail(
  email: EnrichmentEmailInput,
): AmazonOrder | null {
  if (!isAmazonEmail(email)) {
    return null;
  }
  const body = extractEmailBody(email);
  const orderIdMatch =
    ORDER_ID_PATTERN.exec(body) ?? ORDER_ID_PATTERN.exec(email.subject);
  if (orderIdMatch?.[1] === undefined) {
    return null;
  }

  const items = parseAmazonItems(body);
  const totalMatch = ORDER_TOTAL_PATTERN.exec(body);
  const totalCents =
    (totalMatch?.[1] === undefined
      ? undefined
      : tryParseDollarsToCents(totalMatch[1])) ??
    sumCents(items.map((item) => item.priceCents));

  if (totalCents <= 0n) {
    return null;
  }

  const date = parseMonthNameDate(body) ?? emailDateIso(email);
  return {
    orderId: orderIdMatch[1],
    date,
    totalCents,
    items,
    charges: [],
    emailId: email.id,
  };
}

function subsetQualifies(sum: Cents, amount: Cents): boolean {
  return (
    sum - AMAZON_AMOUNT_TOLERANCE_CENTS <= amount &&
    amount * 1000n <=
      sum * MAX_TAX_RATIO_THOUSANDTHS + AMAZON_AMOUNT_TOLERANCE_CENTS * 1000n
  );
}

/**
 * Attributes a partial-shipment charge to the unique item subset whose subtotal
 * plus WA sales tax explains the charge. Falls back to all order items when
 * ambiguous or when the order has > 12 items.
 */
export function selectAmazonItemsForCharge(
  order: AmazonOrder,
  chargeAmountCents: Cents,
): readonly AmazonOrderItem[] {
  const amount = absCents(chargeAmountCents);
  if (absCents(amount - order.totalCents) <= AMAZON_AMOUNT_TOLERANCE_CENTS) {
    return order.items;
  }
  if (order.items.length === 0 || order.items.length > 12) {
    return order.items;
  }

  let qualifying: AmazonOrderItem[] | undefined;
  const maxMask = 1 << order.items.length;
  for (let mask = 1; mask < maxMask; mask += 1) {
    const subset = order.items.filter((_, idx) => (mask & (1 << idx)) !== 0);
    const subsetSum = sumCents(subset.map((item) => item.priceCents));
    if (subsetQualifies(subsetSum, amount)) {
      if (qualifying !== undefined) {
        return order.items;
      }
      qualifying = subset;
    }
  }

  return qualifying ?? order.items;
}

export function buildAmazonSplits(
  transactionAmountCents: Cents,
  items: readonly AmazonOrderItem[],
): EnrichmentSplitProposal[] {
  if (items.length <= 1) {
    return [];
  }
  return allocateSignedSplits(
    transactionAmountCents,
    items.map((item) => ({
      label: item.title,
      weightCents: item.priceCents,
    })),
  );
}

function buildAmazonEvidence(
  tx: EnrichmentTransactionInput,
  order: AmazonOrder,
  items: readonly AmazonOrderItem[],
  amountDiff: Cents,
): VendorMatchEvidence {
  const splits = buildAmazonSplits(tx.amountCents, items);
  const itemSummary =
    items.length > 0
      ? items
          .map((item) => `${item.title} (${formatCents(item.priceCents)})`)
          .join(", ")
      : `Order total ${formatCents(order.totalCents)}`;

  return {
    transactionId: tx.id,
    vendor: "amazon",
    sourceTruth: true,
    confidence: amountDiff === 0n ? 0.99 : 0.96,
    note: `${NOTE_PREFIX}Amazon #${order.orderId}: ${itemSummary}`,
    proposedMerchant: "Amazon",
    ...(splits.length > 0 ? { splits } : {}),
    receiptItems: items.map((item) => ({
      title: item.title,
      amountCents: item.priceCents,
    })),
    emailRefIds: order.emailId === undefined ? [] : [order.emailId],
    documentTitle: `Amazon Order #${order.orderId}`,
  };
}

export function matchAmazonTransactions(
  transactions: readonly EnrichmentTransactionInput[],
  orders: readonly AmazonOrder[],
): VendorMatchEvidence[] {
  const eligible = transactions
    .filter((tx) => tx.isSplit !== true && isAmazonTransaction(tx))
    .toSorted((a, b) => a.date.localeCompare(b.date));

  const matchedTxIds = new Set<string>();
  const usedOrderIds = new Set<string>();
  const evidenceByTx = new Map<string, VendorMatchEvidence>();

  const chargeSlots: AmazonChargeSlot[] = orders.flatMap((order) =>
    order.charges.map((charge) => ({ order, charge, used: false })),
  );

  for (const pairing of buildAmazonChargePairings(eligible, chargeSlots)) {
    if (matchedTxIds.has(pairing.transaction.id) || pairing.target.used) {
      continue;
    }
    pairing.target.used = true;
    matchedTxIds.add(pairing.transaction.id);
    const items = selectAmazonItemsForCharge(
      pairing.target.order,
      pairing.target.charge.amountCents,
    );
    evidenceByTx.set(
      pairing.transaction.id,
      buildAmazonEvidence(
        pairing.transaction,
        pairing.target.order,
        items,
        pairing.amountDiff,
      ),
    );
  }

  const remaining = eligible.filter((tx) => !matchedTxIds.has(tx.id));
  const chargelessOrders = orders.filter((order) => order.charges.length === 0);

  for (const pairing of buildAmazonFallbackPairings(
    remaining,
    chargelessOrders,
  )) {
    if (
      matchedTxIds.has(pairing.transaction.id) ||
      usedOrderIds.has(pairing.target.orderId)
    ) {
      continue;
    }
    usedOrderIds.add(pairing.target.orderId);
    matchedTxIds.add(pairing.transaction.id);
    evidenceByTx.set(
      pairing.transaction.id,
      buildAmazonEvidence(
        pairing.transaction,
        pairing.target,
        pairing.target.items,
        pairing.amountDiff,
      ),
    );
  }

  const results: VendorMatchEvidence[] = [];
  for (const tx of eligible) {
    const ev = evidenceByTx.get(tx.id);
    if (ev !== undefined) {
      results.push(ev);
    }
  }
  return results;
}
