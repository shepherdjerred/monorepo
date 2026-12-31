/** The items of a purchase while they are being typed in. */

import type { TransactionSplit } from "@shepherdjerred/finance/server/types.ts";

export type DraftItem = {
  readonly id: string;
  readonly item: string;
  readonly sku: string;
  readonly category: string;
  /** As typed, so "12." is not rewritten under the cursor. */
  readonly amount: string;
};

const AMOUNT = /^\d{1,9}(?:\.\d{1,2})?$/u;

/** Null when it is not an amount of money. */
export function amountCents(text: string): number | null {
  const trimmed = text.trim();
  return AMOUNT.test(trimmed) ? Math.round(Number(trimmed) * 100) : null;
}

export type DraftCheck =
  | { readonly isReady: true; readonly splits: TransactionSplit[] }
  | { readonly isReady: false; readonly problem: string };

function money(cents: number): string {
  return `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;
}

export function checkDraft(
  items: readonly DraftItem[],
  total: number,
): DraftCheck {
  const splits: TransactionSplit[] = [];
  let left = Math.round(Math.abs(total) * 100);
  for (const item of items) {
    const amount = amountCents(item.amount);
    if (amount === null || item.item.trim() === "" || item.category === "") {
      return {
        isReady: false,
        problem: "Give every item a name, a category and an amount.",
      };
    }
    left -= amount;
    splits.push({ ...item, item: item.item.trim(), amount: amount / 100 });
  }
  if (left === 0) return { isReady: true, splits };
  return {
    isReady: false,
    problem:
      left > 0
        ? `${money(left)} is not in an item yet.`
        : `The items add up to ${money(-left)} too much.`,
  };
}
