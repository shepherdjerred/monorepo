/** Writes what grooming decided, and why, onto the ledger. */

import { absCents } from "@shepherdjerred/finance/engine/money.ts";
import { NOTE_PREFIX } from "@shepherdjerred/finance/enrichment/types.ts";
import { reconcileSplitCents } from "@shepherdjerred/finance/server/enrichment-apply-helpers.ts";
import { resolveCategoryId } from "@shepherdjerred/finance/server/ledger/categories.ts";
import { mergeRefs } from "@shepherdjerred/finance/server/ledger/source-refs.ts";
import { asJsonRecord } from "@shepherdjerred/finance/server/prisma-store-mappers.ts";
import {
  BATCH_TRANSACTION,
  TX_INCLUDE,
  type FinancePrismaClient,
  type FinancePrismaTx,
  type PrismaTransactionWithRelations,
} from "@shepherdjerred/finance/server/prisma-store-types.ts";
import { lockTransactions } from "@shepherdjerred/finance/server/row-lock.ts";
import { z } from "zod";
import type { GroomedProposal, GroomingRecord } from "./types.ts";

export const AUTO_REVIEWER = "enrichment:auto";

const GroomingRecordSchema: z.ZodType<GroomingRecord> = z.object({
  tier: z.union([z.literal(1), z.literal(2), z.literal(3)]).nullable(),
  confidence: z.number(),
  reason: z.string(),
  suggestedCategory: z.string().nullable(),
  fingerprint: z.string().nullable(),
});

export function readGroomingRecord(
  externalRefs: unknown,
): GroomingRecord | undefined {
  return GroomingRecordSchema.safeParse(asJsonRecord(externalRefs)["grooming"])
    .data;
}

function toRecord(proposal: GroomedProposal): GroomingRecord {
  return {
    tier: proposal.tier ?? null,
    confidence: proposal.confidence,
    reason: proposal.reason,
    suggestedCategory: proposal.suggestedCategory ?? null,
    fingerprint: proposal.fingerprint ?? null,
  };
}

async function replaceSplits(
  tx: FinancePrismaTx,
  existing: PrismaTransactionWithRelations,
  proposal: GroomedProposal,
  cents: readonly bigint[],
): Promise<void> {
  await tx.transaction.deleteMany({
    where: { parentTransactionId: existing.id },
  });
  const sign = existing.amountCents < 0n ? -1n : 1n;
  for (const [index, split] of (proposal.splits ?? []).entries()) {
    const amount = cents[index];
    if (amount === undefined) continue;
    const name = split.category ?? proposal.proposedCategory;
    await tx.transaction.create({
      data: {
        accountId: existing.accountId,
        categoryId:
          name === undefined
            ? existing.categoryId
            : await resolveCategoryId(tx, name),
        parentTransactionId: existing.id,
        date: existing.date,
        amountCents: amount * sign,
        merchantName: split.label,
        dedupHash: `${existing.dedupHash}:enrich-split:${String(index)}`,
        externalRefs: { splitId: `${existing.id}-split-${String(index)}` },
      },
    });
  }
}

/** A person's note stays; a receipt's note replaces an older receipt's. */
function nextNote(existing: string | null, proposed: string): string | null {
  const replaceable =
    existing === null || existing === "" || existing.startsWith(NOTE_PREFIX);
  return proposed !== "" && replaceable ? proposed : existing;
}

function rowChanges(
  existing: PrismaTransactionWithRelations,
  proposal: GroomedProposal,
  now: Date,
) {
  const approved = proposal.status === "auto_approved";
  const wasSourceTruth =
    asJsonRecord(existing.externalRefs)["sourceTruth"] === true;
  return {
    merchantName: proposal.proposedMerchant ?? existing.merchantName,
    notes: nextNote(existing.notes, proposal.note),
    needsReview: !approved,
    reviewedAt: approved ? now : null,
    reviewedBy: approved ? AUTO_REVIEWER : null,
    externalRefs: mergeRefs(existing.externalRefs, {
      sourceTruth: wasSourceTruth || proposal.sourceTruth,
      confidence: proposal.confidence,
      grooming: toRecord(proposal),
      ...(proposal.vendor === null ? {} : { enrichedBy: proposal.vendor }),
    }),
  };
}

async function auditChange(
  tx: FinancePrismaTx,
  existing: PrismaTransactionWithRelations,
  proposal: GroomedProposal,
): Promise<void> {
  const category = existing.category?.name ?? null;
  const { merchantName } = existing;
  await tx.auditEvent.create({
    data: {
      actor: "enrichment",
      action: "transaction.enrich",
      entityType: "transaction",
      entityId: existing.id,
      before: { category, merchantName },
      after: {
        status: proposal.status,
        vendor: proposal.vendor,
        category: proposal.proposedCategory ?? category,
        merchantName: proposal.proposedMerchant ?? merchantName,
        ...toRecord(proposal),
      },
    },
  });
}

async function applyProposal(
  tx: FinancePrismaTx,
  proposal: GroomedProposal,
  now: Date,
): Promise<boolean> {
  const existing = await tx.transaction.findUnique({
    where: { id: proposal.transactionId },
    include: TX_INCLUDE,
  });
  // While the model was answering, a person may have settled it, flagged it,
  // hidden it or split it into items. Their decision stands.
  if (
    existing?.needsReview !== true ||
    existing.flaggedAt !== null ||
    existing.isHidden ||
    (existing.isSplitParent && (proposal.splits ?? []).length > 0)
  ) {
    return false;
  }
  if (
    proposal.status === "review" &&
    Bun.deepEquals(
      readGroomingRecord(existing.externalRefs),
      toRecord(proposal),
    )
  ) {
    return false;
  }

  const splitCents = reconcileSplitCents(
    absCents(existing.amountCents),
    proposal.splits ?? [],
  );
  const hasSplits = splitCents.length > 0;
  if (hasSplits) await replaceSplits(tx, existing, proposal, splitCents);
  await tx.transaction.update({
    where: { id: existing.id },
    data: {
      ...rowChanges(existing, proposal, now),
      categoryId:
        proposal.proposedCategory === undefined
          ? existing.categoryId
          : await resolveCategoryId(tx, proposal.proposedCategory),
      isSplitParent: hasSplits || existing.isSplitParent,
    },
  });
  if (proposal.emailRefIds.length > 0) {
    await tx.financeEmailRef.updateMany({
      where: { messageId: { in: [...proposal.emailRefIds] } },
      data: { transactionId: existing.id, processedAt: now },
    });
  }
  await auditChange(tx, existing, proposal);
  return true;
}

export async function applyProposals(
  prisma: FinancePrismaClient,
  now: Date,
  proposals: readonly GroomedProposal[],
): Promise<{ readonly appliedCount: number }> {
  if (proposals.length === 0) return { appliedCount: 0 };
  return prisma.$transaction(async (tx) => {
    await lockTransactions(
      tx,
      proposals.map((proposal) => proposal.transactionId),
    );
    let appliedCount = 0;
    for (const proposal of proposals) {
      if (await applyProposal(tx, proposal, now)) appliedCount += 1;
    }
    return { appliedCount };
  }, BATCH_TRANSACTION);
}
