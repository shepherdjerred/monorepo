/** Ties cash arriving from Schwab to the share sale that produced it. */

import {
  absCents,
  type Cents,
  formatCents,
} from "@shepherdjerred/finance/engine/money.ts";
import {
  type EnrichmentTransactionInput,
  NOTE_PREFIX,
  type VendorMatchEvidence,
} from "@shepherdjerred/finance/enrichment/types.ts";
import { isSchwabEquityTransaction } from "@shepherdjerred/finance/enrichment/vendors/schwab-equity.ts";
import { signedDaysBetween } from "@shepherdjerred/finance/enrichment/vendors/utils.ts";
import type { CashMovement, ShareSale } from "./records.ts";

/** Proceeds settle, then leave, within a few days of the sale. */
const MAX_DAYS_SALE_TO_TRANSFER = 5;
const MAX_DAYS_TRANSFER_TO_BANK = 3;
/** A transfer empties the account, so it can carry a little idle cash too. */
const MAX_IDLE_CASH_CENTS = 100n;

function within(from: string, to: string, maxDays: number): boolean {
  const days = signedDaysBetween(from, to);
  return days !== undefined && days >= 0 && days <= maxDays;
}

/** The latest sale whose proceeds explain the amount that left. */
function saleBehind(
  movement: CashMovement,
  sales: readonly ShareSale[],
): ShareSale | undefined {
  if (movement.type !== "transfer") return undefined;
  return sales
    .filter((sale) => {
      const idle: Cents = -movement.amountCents - sale.proceedsCents;
      return (
        idle >= 0n &&
        idle <= MAX_IDLE_CASH_CENTS &&
        within(sale.soldDate, movement.date, MAX_DAYS_SALE_TO_TRANSFER)
      );
    })
    .toSorted((a, b) => a.soldDate.localeCompare(b.soldDate))
    .at(-1);
}

function describe(movement: CashMovement, sale: ShareSale | undefined): string {
  if (movement.type === "interest") return "Schwab: interest on cash";
  if (sale === undefined) return "Schwab: cash moved from the brokerage";
  const result = sale.gainLossCents < 0n ? "loss" : "gain";
  return `Schwab: sold ${String(sale.quantity)} ${sale.symbol} on ${sale.soldDate} for ${formatCents(sale.proceedsCents)} | cost basis ${formatCents(sale.costBasisCents)} | ${result} ${formatCents(absCents(sale.gainLossCents))}`;
}

function toEvidence(
  tx: EnrichmentTransactionInput,
  movement: CashMovement,
  sale: ShareSale | undefined,
): VendorMatchEvidence {
  return {
    transactionId: tx.id,
    vendor: "schwab-equity",
    sourceTruth: true,
    confidence: 0.99,
    note: `${NOTE_PREFIX}${describe(movement, sale)}`,
    proposedMerchant: "Charles Schwab",
    // No category for a transfer: whether it counts as a share sale depends on
    // whether the brokerage account already reported that sale.
    ...(movement.type === "interest" ? { proposedCategory: "Interest" } : {}),
    emailRefIds: [],
    documentTitle: `Schwab ${movement.type} ${movement.date}`,
  };
}

export function matchBrokerageCash(
  transactions: readonly EnrichmentTransactionInput[],
  movements: readonly CashMovement[],
  sales: readonly ShareSale[],
): VendorMatchEvidence[] {
  const unclaimed = new Set(movements);
  const evidence: VendorMatchEvidence[] = [];
  const eligible = transactions
    .filter(
      (tx) =>
        tx.isSplit !== true &&
        tx.amountCents > 0n &&
        isSchwabEquityTransaction(tx),
    )
    .toSorted((a, b) => a.date.localeCompare(b.date));

  for (const tx of eligible) {
    const [movement, ...others] = [...unclaimed].filter(
      (candidate) =>
        absCents(candidate.amountCents) === tx.amountCents &&
        within(candidate.date, tx.date, MAX_DAYS_TRANSFER_TO_BANK),
    );
    // Two equal amounts in one window cannot be told apart, and the wrong sale
    // would state the wrong gain.
    if (movement === undefined || others.length > 0) continue;
    unclaimed.delete(movement);
    evidence.push(toEvidence(tx, movement, saleBehind(movement, sales)));
  }
  return evidence;
}
