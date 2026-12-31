/** The category Finance would pick for a waiting transaction, and why. */

import { categoryTypeForName } from "@shepherdjerred/finance/engine/flows.ts";
import { severityOf } from "@shepherdjerred/finance/engine/surprise.ts";
import {
  type HistoricalMemoryMatch,
  HistoricalMemoryIndex,
} from "@shepherdjerred/finance/enrichment/memory.ts";
import { flowOf } from "@shepherdjerred/finance/server/ledger/flows.ts";
import { readGroomingRecord } from "@shepherdjerred/finance/server/grooming/apply.ts";
import { toHistory } from "@shepherdjerred/finance/server/grooming/store.ts";
import { UNCATEGORIZED } from "@shepherdjerred/finance/server/prisma-store-mappers.ts";
import {
  AWAITING_REVIEW,
  type FinancePrismaTx,
  type PrismaTransactionWithRelations,
  TX_INCLUDE,
} from "@shepherdjerred/finance/server/prisma-store-types.ts";
import { isForAPerson } from "@shepherdjerred/finance/server/split-items.ts";
import { type Judged, loadLedger } from "./surprises.ts";

export type Suggestion = {
  readonly category: string;
  /** Plain sentence, or null when there is nothing to add. */
  readonly reason: string | null;
  /** Every earlier choice for this merchant was this category. */
  readonly isMatch: boolean;
  /**
   * The money counts as the same thing there: it would not turn a purchase into
   * income, a transfer, a debt payment or an investment, or back.
   */
  readonly keepsKind: boolean;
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

/** Whether the money counts as the same thing once it is filed there. */
function keepsKind(
  row: PrismaTransactionWithRelations,
  category: string,
): boolean {
  if (row.category?.name === category) return true;
  const type = categoryTypeForName(category);
  const filed = {
    ...row,
    category: { name: category, type },
    isTransfer: type === "transfer",
    flowOverride: null,
  };
  return flowOf(filed) === flowOf(row);
}

export function suggest(
  row: PrismaTransactionWithRelations,
  history: MerchantHistory,
): { readonly suggestion: Suggestion | null; readonly reason: string | null } {
  const past = history(row);
  if (past !== null) {
    const isSameKind = keepsKind(row, past.category);
    const reason = describeHistory(past);
    return {
      reason,
      suggestion: {
        category: past.category,
        reason,
        isMatch: isSameKind && !row.isSplitParent,
        keepsKind: isSameKind,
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
      category === undefined
        ? null
        : {
            category,
            reason,
            isMatch: false,
            keepsKind: keepsKind(row, category),
          },
  };
}

export type QueueEntry = {
  readonly row: PrismaTransactionWithRelations;
  readonly suggestion: Suggestion | null;
  readonly reason: string | null;
  readonly judged: Judged;
};

/**
 * Nothing stands out and there is somewhere to file it, so one tap can settle
 * it with the others like it.
 */
export function isUsual({ row, suggestion, judged }: QueueEntry): boolean {
  return (
    row.flaggedAt === null &&
    !isForAPerson(row.externalRefs) &&
    judged.surprises.length === 0 &&
    (row.isSplitParent || suggestion?.keepsKind === true)
  );
}

/** Everything waiting for a person, the most surprising first. */
export async function loadQueue(
  prisma: FinancePrismaTx,
): Promise<readonly QueueEntry[]> {
  const [waiting, ledger] = await Promise.all([
    prisma.transaction.findMany({
      where: AWAITING_REVIEW,
      include: TX_INCLUDE,
      orderBy: [{ date: "desc" }, { createdAt: "desc" }, { id: "desc" }],
    }),
    loadLedger(prisma),
  ]);
  const history = merchantHistory(
    ledger.rows.filter((row) => !row.needsReview),
  );
  const judged = ledger.judge(waiting.map((row) => row.id));
  return waiting
    .map((row) => ({ row, ...suggest(row, history), judged: judged(row.id) }))
    .toSorted(
      (a, b) => severityOf(b.judged.surprises) - severityOf(a.judged.surprises),
    );
}
