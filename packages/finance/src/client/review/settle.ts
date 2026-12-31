/** What a tap on a waiting transaction does. */

import { categoryLabel, cents } from "@shepherdjerred/finance/client/format.ts";
import type { useEdits } from "@shepherdjerred/finance/client/shell/use-edits.ts";
import type { ReviewItem } from "@shepherdjerred/finance/server/transactions/reads.ts";

export type Edits = ReturnType<typeof useEdits>;

/** Money out is the usual case, so only money in carries a sign. */
export function amountOf(transaction: { readonly amount: number }): string {
  return transaction.amount > 0
    ? `+${cents(transaction.amount)}`
    : cents(-transaction.amount);
}

export function isSplit({ transaction }: ReviewItem): boolean {
  return transaction.splits.length > 0;
}

export type Settle = {
  /** Where it goes, e.g. "Groceries". */
  readonly into: string;
  readonly run: () => void;
};

/** The one tap that settles an item, or null when a person has to choose. */
export function settleOf(item: ReviewItem, edits: Edits): Settle | null {
  const { transaction, suggestion } = item;
  if (isSplit(item)) {
    return {
      into: "Its own items",
      run: () => {
        edits.approve(transaction);
      },
    };
  }
  // A person who flagged it did not say its category was wrong.
  if (transaction.flagged && transaction.category !== null) {
    return {
      into: categoryLabel(transaction.category),
      run: () => {
        edits.approve(transaction);
      },
    };
  }
  return suggestion === null
    ? null
    : {
        into: suggestion.category,
        run: () => {
          edits.setCategory(transaction, suggestion.category);
        },
      };
}
