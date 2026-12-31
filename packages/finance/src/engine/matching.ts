/** Matching between ledger rows: card payment pairs and cross-source duplicates. */

import type { Cents } from "./money.ts";
import { diffDays } from "./recurring.ts";

export type PaymentCandidate = {
  readonly id: string;
  readonly accountId: string;
  readonly date: string; // YYYY-MM-DD
  readonly amountCents: Cents;
  readonly accountKind: "bank" | "card" | "other";
  /** Already a transfer, or worded as a payment. */
  readonly mayBePayment: boolean;
  /** Nobody, and no source, has said what it was. */
  readonly isUnsorted: boolean;
};

export type PaymentPair = { readonly bankId: string; readonly cardId: string };

const PAYMENT_WINDOW_DAYS = 5;
/** For a pair with nothing else it could be. Some banks post a week apart. */
const LONE_PAYMENT_WINDOW_DAYS = 10;
const DUPLICATE_WINDOW_DAYS = 3;
/** Shops that put the order number on the statement, e.g. "SHOP*7QX41ZP09". */
const ORDER_REFERENCE_PATTERN = /\*(?=[a-z]*\d)[a-z\d]{8,}$/iu;

function dayGap(a: string, b: string): number {
  return Math.abs(diffDays(a, b));
}

/**
 * Pairs money leaving a bank account with the same amount arriving on a card.
 * The bank side is often filed as ordinary spending, which counts the card's
 * purchases twice.
 */
export function pairCardPayments(
  rows: readonly PaymentCandidate[],
): readonly PaymentPair[] {
  const options = paymentOptions(rows);
  const unsorted = new Set(rows.filter((r) => r.isUnsorted).map((r) => r.id));
  const isLone = (bankId: string, cardId: string) =>
    unsorted.has(bankId) &&
    options.filter((o) => o.bankId === bankId || o.cardId === cardId).length ===
      1;
  const used = new Set<string>();
  const pairs: PaymentPair[] = [];
  for (const { bankId, cardId, gap } of options) {
    if (used.has(bankId) || used.has(cardId)) continue;
    if (gap > PAYMENT_WINDOW_DAYS && !isLone(bankId, cardId)) continue;
    used.add(bankId).add(cardId);
    pairs.push({ bankId, cardId });
  }
  return pairs;
}

/** Every payment the rows allow, the closest days first. */
function paymentOptions(rows: readonly PaymentCandidate[]) {
  const cards = rows.filter(
    (r) => r.accountKind === "card" && r.amountCents > 0n && r.mayBePayment,
  );
  const options: { bankId: string; cardId: string; gap: number }[] = [];
  for (const bank of rows) {
    if (bank.accountKind !== "bank" || bank.amountCents >= 0n) continue;
    for (const card of cards) {
      if (card.amountCents !== -bank.amountCents) continue;
      const gap = dayGap(bank.date, card.date);
      if (gap <= LONE_PAYMENT_WINDOW_DAYS) {
        options.push({ bankId: bank.id, cardId: card.id, gap });
      }
    }
  }
  options.sort(
    (a, b) =>
      a.gap - b.gap ||
      a.bankId.localeCompare(b.bankId) ||
      a.cardId.localeCompare(b.cardId),
  );
  return options;
}

export type LedgerRow = {
  readonly id: string;
  readonly accountId: string;
  readonly date: string; // YYYY-MM-DD
  readonly amountCents: Cents;
  readonly pending: boolean;
  readonly merchant: string;
  /** The bank's own wording, which the parts of a split charge share. */
  readonly statement: string | null;
  /** The id each source gave this row, keyed by source. */
  readonly sourceIds: Readonly<Record<string, string>>;
};

export type IncomingRow = {
  readonly source: string;
  readonly sourceId: string;
  readonly accountId: string;
  readonly date: string;
  /** When the purchase was made, if the source knows. It can post days later. */
  readonly purchaseDate?: string | undefined;
  readonly amountCents: Cents;
  readonly pending: boolean;
  readonly merchant: string;
  readonly statement: string | null;
};

function isSameOrder(incoming: IncomingRow, row: LedgerRow): boolean {
  return (
    incoming.statement !== null &&
    incoming.statement === row.statement &&
    ORDER_REFERENCE_PATTERN.test(incoming.statement)
  );
}

function incomingGap(incoming: IncomingRow, date: string): number {
  const { purchaseDate } = incoming;
  const posted = dayGap(date, incoming.date);
  return purchaseDate === undefined
    ? posted
    : Math.min(posted, dayGap(date, purchaseDate));
}

function sumOf(rows: readonly LedgerRow[]): Cents {
  return rows.reduce((total, row) => total + row.amountCents, 0n);
}

type Named = Pick<LedgerRow, "merchant" | "statement">;

function wordsIn(text: string): readonly string[] {
  return text.toLowerCase().match(/\p{L}{3,}/gu) ?? [];
}

/** Words naming the shop. A statement ends in codes and places, so it gives two. */
function shopWords({ merchant, statement }: Named): readonly string[] {
  return [...wordsIn(merchant), ...wordsIn(statement ?? "").slice(0, 2)];
}

function maySameShop(a: Named, b: Named): boolean {
  const names = new Set(shopWords(a));
  return shopWords(b).some((word) => names.has(word));
}

/**
 * Imported history can hold one charge as several rows, one per item, while the
 * bank reports the total. Another charge may share the shop and day, so the
 * parts may also be all rows but one.
 */
function findSplitCharge(
  incoming: IncomingRow,
  rows: readonly LedgerRow[],
): readonly LedgerRow[] {
  const groups = Map.groupBy(
    rows.filter(
      (row) =>
        row.accountId === incoming.accountId &&
        row.statement !== null &&
        row.sourceIds[incoming.source] === undefined &&
        incomingGap(incoming, row.date) <= DUPLICATE_WINDOW_DAYS &&
        maySameShop(incoming, row),
    ),
    (row) => `${row.date} ${row.statement ?? ""}`,
  );
  for (const group of groups.values()) {
    const options = [
      group,
      ...group.map((other) => group.filter((row) => row !== other)),
    ];
    const parts = options.find(
      (option) => option.length > 1 && sumOf(option) === incoming.amountCents,
    );
    if (parts !== undefined) return parts;
  }
  return [];
}

/**
 * The existing rows an incoming one describes: none when it is new, several
 * when the ledger holds the charge item by item.
 *
 * A row this source already claimed under another id is never a match, so two
 * identical purchases reported by one source stay two purchases. The exception
 * is a pending row, which some sources give a new id once it posts.
 */
export function findExistingRows(
  incoming: IncomingRow,
  rows: readonly LedgerRow[],
): readonly LedgerRow[] {
  const known = rows.filter(
    (r) => r.sourceIds[incoming.source] === incoming.sourceId,
  );
  if (known.length > 0) return known;

  let best: LedgerRow | null = null;
  let bestGap = Number.POSITIVE_INFINITY;
  for (const row of rows) {
    if (
      row.accountId !== incoming.accountId ||
      row.amountCents !== incoming.amountCents ||
      (row.sourceIds[incoming.source] !== undefined &&
        (!row.pending || incoming.pending))
    ) {
      continue;
    }
    const gap = incomingGap(incoming, row.date);
    const isNear = gap <= DUPLICATE_WINDOW_DAYS || isSameOrder(incoming, row);
    if (isNear && gap < bestGap) {
      best = row;
      bestGap = gap;
    }
  }
  return best === null ? findSplitCharge(incoming, rows) : [best];
}
