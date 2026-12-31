/** Writes what grooming decided, and why, onto the ledger. */

import { absCents } from "@shepherdjerred/finance/engine/money.ts";
import { NOTE_PREFIX } from "@shepherdjerred/finance/enrichment/types.ts";
import { reconcileSplitCents } from "@shepherdjerred/finance/server/enrichment-apply-helpers.ts";
import { resolveCategoryId } from "@shepherdjerred/finance/server/ledger/categories.ts";
import { mergeRefs } from "@shepherdjerred/finance/server/ledger/source-refs.ts";
import { asJsonRecord } from "@shepherdjerred/finance/server/prisma-store-mappers.ts";
import {
  BATCH_TRANSACTION,
  type FinancePrismaClient,
  type FinancePrismaTx,
  type PrismaTransactionWithRelations,
} from "@shepherdjerred/finance/server/prisma-store-types.ts";
import { lockTransactions } from "@shepherdjerred/finance/server/row-lock.ts";
import { z } from "zod";
import type {
  GroomedProposal,
  GroomingInput,
  GroomingRecord,
} from "./types.ts";

export const AUTO_REVIEWER = "enrichment:auto";
/** In `externalRefs`: when the model last failed on a row. */
export const FAILED_AT_KEY = "groomingFailedAt";
/** In `externalRefs`: the receipt or statement a row was explained with. */
export const EVIDENCE_KEY = "evidence";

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
    suggestedCategory:
      proposal.status === "review"
        ? (proposal.suggestedCategory ?? proposal.proposedCategory ?? null)
        : null,
    fingerprint: proposal.fingerprint ?? null,
  };
}

async function writeSplits(
  tx: FinancePrismaTx,
  existing: PrismaTransactionWithRelations,
  splits: {
    readonly proposal: GroomedProposal;
    readonly cents: readonly bigint[];
    /** Where an item goes that the receipt does not place. */
    readonly categoryId: string | null;
  },
): Promise<void> {
  const sign = existing.amountCents < 0n ? -1n : 1n;
  for (const [index, split] of (splits.proposal.splits ?? []).entries()) {
    const amount = splits.cents[index];
    if (amount === undefined) continue;
    await tx.transaction.create({
      data: {
        accountId: existing.accountId,
        categoryId:
          split.category === undefined
            ? splits.categoryId
            : await resolveCategoryId(tx, split.category),
        parentTransactionId: existing.id,
        date: existing.date,
        amountCents: amount * sign,
        merchantName: split.label,
        // What somebody said the purchase counts as holds for its items.
        isTransfer: existing.isTransfer,
        flowOverride: existing.flowOverride,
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

type Filing = {
  readonly categoryId: string | null;
  readonly categoryName: string | null;
  readonly merchantName: string;
  readonly splitCents: readonly bigint[];
};

/**
 * What the row becomes. A guess that waits for a person changes nothing that
 * counts: not the category, not the items, and not the name, which can say
 * what the money was.
 */
async function toFiling(
  tx: FinancePrismaTx,
  existing: PrismaTransactionWithRelations,
  proposal: GroomedProposal,
): Promise<Filing> {
  const kept = {
    categoryId: existing.categoryId,
    categoryName: existing.category?.name ?? null,
  };
  if (proposal.status === "review") {
    return { ...kept, merchantName: existing.merchantName, splitCents: [] };
  }
  const { proposedCategory } = proposal;
  return {
    ...(proposedCategory === undefined
      ? kept
      : {
          categoryId: await resolveCategoryId(tx, proposedCategory),
          categoryName: proposedCategory,
        }),
    merchantName: proposal.proposedMerchant ?? existing.merchantName,
    splitCents: reconcileSplitCents(
      absCents(existing.amountCents),
      proposal.splits ?? [],
    ),
  };
}

function reviewChanges(
  existing: PrismaTransactionWithRelations,
  proposal: GroomedProposal,
  now: Date,
) {
  const approved = proposal.status === "auto_approved";
  const wasSourceTruth =
    asJsonRecord(existing.externalRefs)["sourceTruth"] === true;
  return {
    notes: nextNote(existing.notes, proposal.note),
    needsReview: !approved,
    reviewedAt: approved ? now : null,
    reviewedBy: approved ? AUTO_REVIEWER : null,
    externalRefs: mergeRefs(existing.externalRefs, {
      sourceTruth: wasSourceTruth || proposal.sourceTruth,
      confidence: proposal.confidence,
      grooming: toRecord(proposal),
      [FAILED_AT_KEY]: null,
      [EVIDENCE_KEY]: proposal.evidenceKey ?? null,
      ...(proposal.vendor === null ? {} : { enrichedBy: proposal.vendor }),
    }),
  };
}

async function auditChange(
  tx: FinancePrismaTx,
  existing: PrismaTransactionWithRelations,
  proposal: GroomedProposal,
  filing: Filing,
): Promise<void> {
  await tx.auditEvent.create({
    data: {
      actor: "enrichment",
      action: "transaction.enrich",
      entityType: "transaction",
      entityId: existing.id,
      before: {
        category: existing.category?.name ?? null,
        merchantName: existing.merchantName,
      },
      after: {
        status: proposal.status,
        vendor: proposal.vendor,
        category: filing.categoryName,
        merchantName: filing.merchantName,
        ...toRecord(proposal),
      },
    },
  });
}

async function applyProposal(
  tx: FinancePrismaTx,
  existing: PrismaTransactionWithRelations,
  proposal: GroomedProposal,
  now: Date,
): Promise<boolean> {
  if (
    proposal.status === "review" &&
    Bun.deepEquals(
      readGroomingRecord(existing.externalRefs),
      toRecord(proposal),
    )
  ) {
    return false;
  }

  const filing = await toFiling(tx, existing, proposal);
  const { categoryId, merchantName, splitCents } = filing;
  if (splitCents.length > 0) {
    await writeSplits(tx, existing, {
      proposal,
      cents: splitCents,
      categoryId,
    });
  }
  await tx.transaction.update({
    where: { id: existing.id },
    data: {
      ...reviewChanges(existing, proposal, now),
      categoryId,
      merchantName,
      isSplitParent: splitCents.length > 0,
    },
  });
  if (proposal.emailRefIds.length > 0) {
    await tx.financeEmailRef.updateMany({
      where: { messageId: { in: [...proposal.emailRefIds] } },
      data: { transactionId: existing.id, processedAt: now },
    });
  }
  await auditChange(tx, existing, proposal, filing);
  return true;
}

export async function applyProposals(
  prisma: FinancePrismaClient,
  now: Date,
  batch: {
    readonly proposals: readonly GroomedProposal[];
    readonly versions: GroomingInput["versions"];
  },
): Promise<{ readonly appliedCount: number }> {
  const { proposals, versions } = batch;
  if (proposals.length === 0) return { appliedCount: 0 };
  return prisma.$transaction(async (tx) => {
    const rows = await lockTransactions(
      tx,
      proposals.map((proposal) => proposal.transactionId),
    );
    let appliedCount = 0;
    for (const proposal of proposals) {
      const row = rows.get(proposal.transactionId);
      // While the model was answering, a person may have filed, flagged, hidden,
      // split or corrected it. Whatever they did stands.
      if (
        row?.needsReview !== true ||
        row.updatedAt.getTime() !== versions.get(row.id)?.getTime()
      ) {
        continue;
      }
      if (await applyProposal(tx, row, proposal, now)) appliedCount += 1;
    }
    return { appliedCount };
  }, BATCH_TRANSACTION);
}

export async function rememberFailures(
  prisma: FinancePrismaClient,
  now: Date,
  ids: readonly string[],
): Promise<void> {
  if (ids.length === 0) return;
  await prisma.$transaction(async (tx) => {
    const rows = await lockTransactions(tx, ids);
    for (const row of rows.values()) {
      if (!row.needsReview) continue;
      await tx.transaction.update({
        where: { id: row.id },
        data: {
          externalRefs: mergeRefs(row.externalRefs, {
            [FAILED_AT_KEY]: now.toISOString(),
          }),
        },
      });
    }
  }, BATCH_TRANSACTION);
}
