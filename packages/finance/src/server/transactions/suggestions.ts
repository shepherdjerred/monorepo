/** The category Finance would pick for a waiting transaction, and why. */

import { categoryTypeForName } from "@shepherdjerred/finance/engine/flows.ts";
import {
  type HistoricalMemoryMatch,
  HistoricalMemoryIndex,
} from "@shepherdjerred/finance/enrichment/memory.ts";
import { readGroomingRecord } from "@shepherdjerred/finance/server/grooming/apply.ts";
import { toHistory } from "@shepherdjerred/finance/server/grooming/store.ts";
import { UNCATEGORIZED } from "@shepherdjerred/finance/server/prisma-store-mappers.ts";
import {
  AWAITING_REVIEW,
  type FinancePrismaClient,
  type PrismaTransactionWithRelations,
  TX_INCLUDE,
} from "@shepherdjerred/finance/server/prisma-store-types.ts";

export type Suggestion = {
  readonly category: string;
  /** Plain sentence, or null when there is nothing to add. */
  readonly reason: string | null;
  /** Every earlier choice for this merchant was this category. */
  readonly isMatch: boolean;
};

type MerchantHistory = (
  row: PrismaTransactionWithRelations,
) => HistoricalMemoryMatch | null;

/** Refunds and purchases are looked up apart: money back says little. */
function directionOf(row: { readonly amountCents: bigint }): "in" | "out" {
  return row.amountCents < 0n ? "out" : "in";
}

function merchantHistory(
  reviewed: readonly PrismaTransactionWithRelations[],
): MerchantHistory {
  const indexOf = (direction: "in" | "out") =>
    new HistoricalMemoryIndex(
      toHistory(reviewed.filter((row) => directionOf(row) === direction)),
      { minSamples: 2, minConsistency: 1 },
    );
  const indexes = { in: indexOf("in"), out: indexOf("out") };
  return (row) => indexes[directionOf(row)].lookupMerchant(row.merchantName);
}

function describeHistory(match: HistoricalMemoryMatch): string {
  const count =
    match.sampleCount === 2
      ? "both earlier ones"
      : `all ${String(match.sampleCount)} earlier ones`;
  return `You put ${count} from here in ${match.category}.`;
}

export function suggest(
  row: PrismaTransactionWithRelations,
  history: MerchantHistory,
): { readonly suggestion: Suggestion | null; readonly reason: string | null } {
  const past = history(row);
  if (past !== null) {
    // A move between accounts is not a purchase, whatever it was called.
    const isSameKind =
      row.isTransfer === (categoryTypeForName(past.category) === "transfer");
    const reason = describeHistory(past);
    return {
      reason,
      suggestion: {
        category: past.category,
        reason,
        isMatch: isSameKind && !row.isSplitParent,
      },
    };
  }
  const record = readGroomingRecord(row.externalRefs);
  const reason =
    record === undefined || record.reason === "" ? null : record.reason;
  const current = row.category?.name;
  const category =
    record?.suggestedCategory ??
    (current === UNCATEGORIZED ? undefined : current);
  return {
    reason,
    suggestion:
      category === undefined ? null : { category, reason, isMatch: false },
  };
}

export async function loadQueue(prisma: FinancePrismaClient): Promise<
  readonly {
    readonly row: PrismaTransactionWithRelations;
    readonly suggestion: Suggestion | null;
    readonly reason: string | null;
  }[]
> {
  const [waiting, reviewed] = await Promise.all([
    prisma.transaction.findMany({
      where: AWAITING_REVIEW,
      include: TX_INCLUDE,
      orderBy: [{ date: "desc" }, { createdAt: "desc" }, { id: "desc" }],
    }),
    prisma.transaction.findMany({
      where: { isHidden: false, parentTransactionId: null, needsReview: false },
      include: { category: true },
    }),
  ]);
  const history = merchantHistory(reviewed);
  return waiting.map((row) => ({ row, ...suggest(row, history) }));
}
