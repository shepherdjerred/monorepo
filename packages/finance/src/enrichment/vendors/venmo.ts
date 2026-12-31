/**
 * Venmo IMAP P2P notification email parser and matcher.
 * Extracts counterparty, memo, direction (`sent` | `received`), exact amount
 * in bigint cents, and date.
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
  emailDateIso,
  extractEmailBody,
  parseMonthNameDate,
  tryParseDollarsToCents,
  isFromDomain,
} from "./utils.ts";

export type VenmoDirection = "sent" | "received";

export type VenmoPaymentEmail = {
  readonly transactionId: string;
  readonly date: string; // YYYY-MM-DD
  readonly direction: VenmoDirection;
  readonly counterparty: string;
  readonly amountCents: Cents; // negative for sent, positive for received
  readonly memo: string;
  readonly emailId?: string;
};

const VENMO_MERCHANT_PATTERN = /\bvenmo\b/i;

// Linear-time patterns for standard Venmo P2P subjects:
// - "You paid Jane Doe $45.00"
// - "Jane Doe paid you $45.00"
// - "You completed Jane Doe's $45.00 charge request"
const SUBJECT_SENT_PATTERN =
  /^You (?:paid|sent) (?<party>[^$]+) \$(?<amount>[\d,]+\.\d{2})/i;
const SUBJECT_COMPLETED_REQ_PATTERN =
  /^You completed (?<party>[^$']+)'s \$(?<amount>[\d,]+\.\d{2})/i;
const SUBJECT_RECEIVED_PATTERN =
  /^(?<party>[^$]+) paid you \$(?<amount>[\d,]+\.\d{2})/i;
const SUBJECT_RECEIVED_REQ_PATTERN =
  /^(?<party>[^$]+) completed your \$(?<amount>[\d,]+\.\d{2})/i;

const BODY_NOTE_PATTERN = /(?:^|\n)[ \t]*(?:Note|Memo|For):[ \t]*(.+)/i;
const BODY_TX_ID_PATTERN =
  /(?:Transaction ID|Payment ID):[ \t]*([A-Z0-9-]{6,})/i;
const BODY_DATE_PATTERN =
  /(?:Date|Transfer Date):[ \t]*([a-z]{3,9}\.? \d{1,2},? \d{4})/i;

/** Email and statement copies of a payment have different ids. */
function paymentKey(payment: VenmoPaymentEmail): string {
  return payment.emailId ?? payment.transactionId;
}

const MAX_DAYS_DIFF = 2;
const AMOUNT_TOLERANCE_CENTS = 2n;

export function isVenmoEmail(email: EnrichmentEmailInput): boolean {
  return isFromDomain(email.fromAddress, "venmo.com");
}

export function isVenmoTransaction(tx: EnrichmentTransactionInput): boolean {
  return (
    VENMO_MERCHANT_PATTERN.test(tx.merchant) ||
    VENMO_MERCHANT_PATTERN.test(tx.originalStatement ?? "")
  );
}

const SUBJECT_PATTERNS: readonly (readonly [RegExp, VenmoDirection])[] = [
  [SUBJECT_SENT_PATTERN, "sent"],
  [SUBJECT_COMPLETED_REQ_PATTERN, "sent"],
  [SUBJECT_RECEIVED_PATTERN, "received"],
  [SUBJECT_RECEIVED_REQ_PATTERN, "received"],
];

function extractSubjectMatch(
  trimmed: string,
  pattern: RegExp,
  direction: VenmoDirection,
): {
  readonly direction: VenmoDirection;
  readonly counterparty: string;
  readonly amountCents: Cents;
} | null {
  const match = pattern.exec(trimmed);
  const groups = match?.groups;
  if (groups === undefined) {
    return null;
  }
  const amount = tryParseDollarsToCents(groups["amount"] ?? "");
  const party = (groups["party"] ?? "").trim();
  if (amount === undefined || amount <= 0n || party.length === 0) {
    return null;
  }
  return {
    direction,
    counterparty: party,
    amountCents: direction === "sent" ? -amount : amount,
  };
}

function parseSubject(subject: string): {
  readonly direction: VenmoDirection;
  readonly counterparty: string;
  readonly amountCents: Cents;
} | null {
  const trimmed = subject.trim().replaceAll(/\s+/g, " ");
  for (const [pattern, direction] of SUBJECT_PATTERNS) {
    const parsed = extractSubjectMatch(trimmed, pattern, direction);
    if (parsed !== null) {
      return parsed;
    }
  }
  return null;
}

export function parseVenmoEmail(
  email: EnrichmentEmailInput,
): VenmoPaymentEmail | null {
  if (!isVenmoEmail(email)) {
    return null;
  }

  const parsedSubject = parseSubject(email.subject);
  if (parsedSubject === null) {
    return null;
  }

  const body = extractEmailBody(email);
  const memo = (BODY_NOTE_PATTERN.exec(body)?.[1] ?? "").trim();
  const txId = BODY_TX_ID_PATTERN.exec(body)?.[1] ?? email.id;

  const bodyDateMatch = BODY_DATE_PATTERN.exec(body);
  const date =
    (bodyDateMatch?.[1] === undefined
      ? undefined
      : parseMonthNameDate(bodyDateMatch[1])) ?? emailDateIso(email);

  return {
    transactionId: txId,
    date,
    direction: parsedSubject.direction,
    counterparty: parsedSubject.counterparty,
    amountCents: parsedSubject.amountCents,
    memo,
    emailId: email.id,
  };
}

function findBestVenmoPayment(
  tx: EnrichmentTransactionInput,
  payments: readonly VenmoPaymentEmail[],
  usedPaymentIds: ReadonlySet<string>,
): VenmoPaymentEmail | undefined {
  let best:
    | { readonly payment: VenmoPaymentEmail; readonly days: number }
    | undefined;

  for (const payment of payments) {
    if (usedPaymentIds.has(paymentKey(payment))) {
      continue;
    }
    const days = daysBetween(tx.date, payment.date);
    if (days === undefined || days > MAX_DAYS_DIFF) {
      continue;
    }
    if (
      absCents(tx.amountCents - payment.amountCents) > AMOUNT_TOLERANCE_CENTS
    ) {
      continue;
    }
    if (best === undefined || days < best.days) {
      best = { payment, days };
    }
  }

  return best?.payment;
}

function buildVenmoEvidence(
  tx: EnrichmentTransactionInput,
  payment: VenmoPaymentEmail,
): VendorMatchEvidence {
  const verb = payment.direction === "sent" ? "Paid" : "Received from";
  const memoSuffix = payment.memo.length > 0 ? ` — "${payment.memo}"` : "";
  const docKind = payment.direction === "sent" ? "Payment" : "Receipt";

  return {
    transactionId: tx.id,
    vendor: "venmo",
    sourceTruth: true,
    confidence: 0.99,
    note: `${NOTE_PREFIX}Venmo: ${verb} ${payment.counterparty} ${formatCents(absCents(payment.amountCents))}${memoSuffix}`,
    proposedMerchant: `Venmo — ${payment.counterparty}`,
    emailRefIds: payment.emailId === undefined ? [] : [payment.emailId],
    documentTitle: `Venmo ${docKind} (${payment.counterparty}) ${payment.date}`,
  };
}

export function matchVenmoTransactions(
  transactions: readonly EnrichmentTransactionInput[],
  payments: readonly VenmoPaymentEmail[],
): VendorMatchEvidence[] {
  const eligible = transactions
    .filter(
      (tx) =>
        tx.isSplit !== true &&
        tx.categoryType !== "transfer" &&
        tx.category?.toLowerCase() !== "transfer" &&
        isVenmoTransaction(tx),
    )
    .toSorted((a, b) => a.date.localeCompare(b.date));

  const usedPaymentIds = new Set<string>();
  const evidence: VendorMatchEvidence[] = [];

  for (const tx of eligible) {
    const payment = findBestVenmoPayment(tx, payments, usedPaymentIds);
    if (payment === undefined) {
      continue;
    }
    usedPaymentIds.add(paymentKey(payment));
    evidence.push(buildVenmoEvidence(tx, payment));
  }

  return evidence;
}
