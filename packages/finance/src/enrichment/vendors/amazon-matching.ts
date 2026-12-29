/**
 * Best-first charge pairing helpers for Amazon order matching.
 */

import { type Cents, absCents } from "@shepherdjerred/finance/engine/money.ts";
import type { EnrichmentTransactionInput } from "@shepherdjerred/finance/enrichment/types.ts";
import { daysBetween } from "./utils.ts";

export type AmazonOrderItem = {
  readonly title: string;
  readonly priceCents: Cents;
  readonly quantity: number;
};

export type AmazonCharge = {
  readonly date: string; // YYYY-MM-DD
  readonly amountCents: Cents; // positive = charge, negative = refund
};

export type AmazonOrder = {
  readonly orderId: string;
  readonly date: string; // YYYY-MM-DD
  readonly totalCents: Cents;
  readonly items: readonly AmazonOrderItem[];
  readonly charges: readonly AmazonCharge[];
  readonly emailId?: string;
};

export const AMAZON_AMOUNT_TOLERANCE_CENTS = 2n;
export const AMAZON_DATE_WINDOW_DAYS = 3;

export type AmazonPairing<T> = {
  readonly transaction: EnrichmentTransactionInput;
  readonly target: T;
  readonly dateDiff: number;
  readonly amountDiff: Cents;
  readonly orderId: string;
};

export type AmazonChargeSlot = {
  readonly order: AmazonOrder;
  readonly charge: AmazonCharge;
  used: boolean;
};

function comparePairings<T>(a: AmazonPairing<T>, b: AmazonPairing<T>): number {
  if (a.dateDiff !== b.dateDiff) {
    return a.dateDiff - b.dateDiff;
  }
  if (a.amountDiff !== b.amountDiff) {
    return a.amountDiff < b.amountDiff ? -1 : 1;
  }
  return (
    a.transaction.date.localeCompare(b.transaction.date) ||
    a.orderId.localeCompare(b.orderId) ||
    a.transaction.id.localeCompare(b.transaction.id)
  );
}

export function buildAmazonChargePairings(
  eligible: readonly EnrichmentTransactionInput[],
  chargeSlots: readonly AmazonChargeSlot[],
): AmazonPairing<AmazonChargeSlot>[] {
  const pairings: AmazonPairing<AmazonChargeSlot>[] = [];
  for (const tx of eligible) {
    const txAbs = absCents(tx.amountCents);
    for (const slot of chargeSlots) {
      const signCompatible =
        (tx.amountCents < 0n && slot.charge.amountCents > 0n) ||
        (tx.amountCents > 0n && slot.charge.amountCents < 0n);
      const amountDiff = absCents(txAbs - absCents(slot.charge.amountCents));
      const dateDiff = daysBetween(tx.date, slot.charge.date);
      if (
        signCompatible &&
        dateDiff !== undefined &&
        dateDiff <= AMAZON_DATE_WINDOW_DAYS &&
        amountDiff <= AMAZON_AMOUNT_TOLERANCE_CENTS
      ) {
        pairings.push({
          transaction: tx,
          target: slot,
          dateDiff,
          amountDiff,
          orderId: slot.order.orderId,
        });
      }
    }
  }
  return pairings.toSorted(comparePairings);
}

function bestFallbackDiff(txAbs: Cents, order: AmazonOrder): Cents | undefined {
  const totalDiff = absCents(txAbs - order.totalCents);
  if (totalDiff <= AMAZON_AMOUNT_TOLERANCE_CENTS) {
    return totalDiff;
  }
  const singleItem = order.items.length === 1 ? order.items[0] : undefined;
  if (singleItem === undefined) {
    return undefined;
  }
  const itemDiff = absCents(txAbs - singleItem.priceCents);
  return itemDiff <= AMAZON_AMOUNT_TOLERANCE_CENTS ? itemDiff : undefined;
}

export function buildAmazonFallbackPairings(
  remaining: readonly EnrichmentTransactionInput[],
  chargelessOrders: readonly AmazonOrder[],
): AmazonPairing<AmazonOrder>[] {
  const pairings: AmazonPairing<AmazonOrder>[] = [];
  for (const tx of remaining) {
    const txAbs = absCents(tx.amountCents);
    for (const order of chargelessOrders) {
      const dateDiff = daysBetween(tx.date, order.date);
      const amountDiff =
        dateDiff !== undefined && dateDiff <= AMAZON_DATE_WINDOW_DAYS
          ? bestFallbackDiff(txAbs, order)
          : undefined;
      if (dateDiff !== undefined && amountDiff !== undefined) {
        pairings.push({
          transaction: tx,
          target: order,
          dateDiff,
          amountDiff,
          orderId: order.orderId,
        });
      }
    }
  }
  return pairings.toSorted(comparePairings);
}
