/** Matching between ledger rows: card payment pairs and cross-source duplicates. */

import type { Cents } from "./money.ts";
import { diffDays } from "./recurring.ts";

export type PaymentCandidate = {
  readonly id: string;
  readonly accountId: string;
  readonly date: string; // YYYY-MM-DD
  readonly amountCents: Cents;
  readonly accountKind: "bank" | "card" | "other";
  /** Already a transfer, or not categorized yet. */
  readonly mayBePayment: boolean;
};

export type PaymentPair = { readonly bankId: string; readonly cardId: string };

const PAYMENT_WINDOW_DAYS = 5;
const DUPLICATE_WINDOW_DAYS = 3;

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
  const cards = rows.filter(
    (r) => r.accountKind === "card" && r.amountCents > 0n && r.mayBePayment,
  );
  const options: { bankId: string; cardId: string; gap: number }[] = [];
  for (const bank of rows) {
    if (bank.accountKind !== "bank" || bank.amountCents >= 0n) continue;
    for (const card of cards) {
      if (card.amountCents !== -bank.amountCents) continue;
      const gap = dayGap(bank.date, card.date);
      if (gap <= PAYMENT_WINDOW_DAYS) {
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
  const used = new Set<string>();
  const pairs: PaymentPair[] = [];
  for (const { bankId, cardId } of options) {
    if (used.has(bankId) || used.has(cardId)) continue;
    used.add(bankId).add(cardId);
    pairs.push({ bankId, cardId });
  }
  return pairs;
}

export type LedgerRow = {
  readonly id: string;
  readonly accountId: string;
  readonly date: string; // YYYY-MM-DD
  readonly amountCents: Cents;
  readonly pending: boolean;
  /** The id each source gave this row, keyed by source. */
  readonly sourceIds: Readonly<Record<string, string>>;
};

export type IncomingRow = {
  readonly source: string;
  readonly sourceId: string;
  readonly accountId: string;
  readonly date: string;
  readonly amountCents: Cents;
  readonly pending: boolean;
};

/**
 * The existing row an incoming one describes, or null when it is new.
 *
 * A row this source already claimed under another id is never a match, so two
 * identical purchases reported by one source stay two purchases. The exception
 * is a pending row, which some sources give a new id once it posts.
 */
export function findExistingRow(
  incoming: IncomingRow,
  rows: readonly LedgerRow[],
): LedgerRow | null {
  const known = rows.find(
    (r) => r.sourceIds[incoming.source] === incoming.sourceId,
  );
  if (known !== undefined) return known;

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
    const gap = dayGap(row.date, incoming.date);
    if (gap <= DUPLICATE_WINDOW_DAYS && gap < bestGap) {
      best = row;
      bestGap = gap;
    }
  }
  return best;
}
