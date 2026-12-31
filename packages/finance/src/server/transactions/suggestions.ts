/** The category Finance would pick for a waiting transaction, and why. */

import {
  categoryPurpose,
  categoryTypeForName,
} from "@shepherdjerred/finance/engine/flows.ts";
import { severityOf } from "@shepherdjerred/finance/engine/surprise.ts";
import {
  type HistoricalMemoryMatch,
  HistoricalMemoryIndex,
} from "@shepherdjerred/finance/enrichment/memory.ts";
import { readGroomingRecord } from "@shepherdjerred/finance/server/grooming/apply.ts";
import { toHistory } from "@shepherdjerred/finance/server/grooming/store.ts";
import { UNCATEGORIZED } from "@shepherdjerred/finance/server/prisma-store-mappers.ts";
import {
  AWAITING_REVIEW,
  type FinancePrismaTx,
  type PrismaTransactionWithRelations,
  TX_INCLUDE,
} from "@shepherdjerred/finance/server/prisma-store-types.ts";
import { type Judged, loadLedger } from "./surprises.ts";

export type Suggestion = {
  readonly category: string;
  /** Plain sentence, or null when there is nothing to add. */
  readonly reason: string | null;
  /** Every earlier choice for this merchant was this category. */
  readonly isMatch: boolean;
  /**
   * It would not turn a purchase into income, a transfer, a debt payment or an
   * investment, or back. Grooming asks a person about the same changes.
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

function keepsKind(
  row: PrismaTransactionWithRelations,
  category: string,
): boolean {
  const type = categoryTypeForName(category);
  const current = row.category;
  // A move between accounts is not a purchase, whatever it was called.
  if (row.isTransfer !== (type === "transfer")) return false;
  // Another category would drop what a person said this counts as.
  if (row.flowOverride !== null && current?.name !== category) return false;
  return current === null ||
    current === undefined ||
    current.name === UNCATEGORIZED
    ? type !== "income" || row.amountCents > 0n
    : categoryPurpose(current.name, current.type) ===
        categoryPurpose(category, type);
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
