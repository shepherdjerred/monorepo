import type { Account as PrismaAccount } from "#generated/prisma/client.ts";
import type {
  ConnectorSyncResult,
  NormalizedAccount,
} from "@shepherdjerred/finance/connectors/ports/types.ts";
import { absCents } from "@shepherdjerred/finance/engine/money.ts";
import type { EnrichmentProposal } from "@shepherdjerred/finance/enrichment/types.ts";
import type { ConnectorIngestSummary } from "./demo-store-sync-ops.ts";
import {
  isAssetAccountType,
  mapNormalizedAccountType,
  reconcileSplitCents,
} from "./enrichment-apply-helpers.ts";
import { followMerge } from "./ledger/account-links.ts";
import { markCardPayments } from "./ledger/card-payments.ts";
import { resolveCategoryId } from "./ledger/categories.ts";
import { recordSync } from "./ledger/connections.ts";
import { ledgerDay } from "./ledger/date.ts";
import { ingestTransaction } from "./ledger/ingest.ts";
import { NEW_ACCOUNT_REASON, type SourceId } from "./ledger/source-health.ts";
import { mergeRefs } from "./ledger/source-refs.ts";
import { asJsonRecord } from "./prisma-store-mappers.ts";
import {
  BATCH_TRANSACTION,
  TX_INCLUDE,
  type FinancePrismaClient,
  type FinancePrismaTx,
} from "./prisma-store-types.ts";

type AccountSync = {
  readonly source: SourceId;
  readonly connectionId: string | null;
  readonly syncedAt: Date;
};

/** A source renames accounts, so a name only identifies an unlinked one. */
async function findSyncedAccount(
  tx: FinancePrismaTx,
  acc: NormalizedAccount,
): Promise<PrismaAccount | null> {
  const linked = await tx.account.findFirst({
    where: { externalId: acc.externalId },
  });
  if (linked !== null) return followMerge(tx, linked);
  const named = await tx.account.findFirst({ where: { name: acc.name } });
  return named?.externalId === null ? followMerge(tx, named) : null;
}

/**
 * A new account may be one the ledger already tracks under another source, so
 * it is stored but not counted until somebody places it.
 */
async function holdNewAccount(
  tx: FinancePrismaTx,
  acc: NormalizedAccount,
  sync: AccountSync,
): Promise<void> {
  await tx.account.create({
    data: {
      name: acc.name,
      type: mapNormalizedAccountType(acc.type),
      isAsset: isAssetAccountType(acc.type),
      status: "excluded",
      statusReason: NEW_ACCOUNT_REASON,
      balanceCents: BigInt(acc.balance.currentCents),
      externalId: acc.externalId,
      connectionId: sync.connectionId,
      institutionName: acc.institutionName,
      mask: acc.mask ?? null,
      lastSyncedAt: new Date(acc.balance.asOf),
      externalRefs: { connector: sync.source, adapterKey: acc.adapterKey },
    },
  });
}

async function syncAccount(
  tx: FinancePrismaTx,
  acc: NormalizedAccount,
  sync: AccountSync,
): Promise<string | null> {
  const existing = await findSyncedAccount(tx, acc);
  if (existing === null) {
    await holdNewAccount(tx, acc, sync);
    return null;
  }
  if (existing.status === "excluded") return null;

  const prismaType = mapNormalizedAccountType(acc.type);
  const keepExistingType = existing.type !== "other" && prismaType === "other";
  const balanceCents = BigInt(acc.balance.currentCents);
  // The source's own reading time, not ours: a disconnected bank keeps
  // returning its last balance.
  const readAt = new Date(acc.balance.asOf);
  await tx.account.update({
    where: { id: existing.id },
    data: {
      type: keepExistingType ? existing.type : prismaType,
      isAsset: keepExistingType
        ? existing.isAsset
        : isAssetAccountType(acc.type),
      balanceCents,
      ...(existing.externalId === null ? { externalId: acc.externalId } : {}),
      connectionId: sync.connectionId,
      institutionName: acc.institutionName,
      mask: acc.mask ?? null,
      lastSyncedAt: readAt,
    },
  });
  const asOfDate = ledgerDay(readAt);
  await tx.balanceSnapshot.upsert({
    where: { accountId_asOfDate: { accountId: existing.id, asOfDate } },
    update: { balanceCents, source: sync.source, createdAt: sync.syncedAt },
    create: {
      accountId: existing.id,
      asOfDate,
      balanceCents,
      source: sync.source,
    },
  });
  return existing.id;
}

export async function ingestConnectorSyncResultOp(
  prisma: FinancePrismaClient,
  source: SourceId,
  result: ConnectorSyncResult,
  now: Date,
): Promise<ConnectorIngestSummary> {
  const syncedAt = new Date(result.syncedAt);

  return prisma.$transaction(async (tx) => {
    const connectionIds = await recordSync(tx, source, result, syncedAt);
    const accountIds = new Map<string, string | null>();
    for (const acc of result.accounts) {
      const connectionId = connectionIds.get(acc.institutionName) ?? null;
      accountIds.set(
        acc.externalId,
        await syncAccount(tx, acc, { source, connectionId, syncedAt }),
      );
    }

    let transactionsIngested = 0;
    for (const item of result.transactions) {
      const accountId = accountIds.get(item.accountExternalId);
      if (accountId === undefined) {
        throw new Error(
          `${source} sent a transaction for an account it did not list`,
        );
      }
      if (accountId === null) continue;
      const outcome = await ingestTransaction(tx, {
        source,
        sourceId: item.externalId,
        accountId,
        date: item.postedDate,
        purchaseDate: item.authorizedDate,
        amountCents: BigInt(item.amountCents),
        merchantName: item.merchantName,
        originalStatement: item.statementDescription,
        category: item.category,
        pending: item.pending,
        dedupHash: item.dedupHash,
        refs: { source, adapterKey: item.adapterKey },
      });
      if (outcome.created) transactionsIngested += 1;
    }
    await markCardPayments(tx, ledgerDay(now));

    return {
      transactionsIngested,
      balancesUpdated: new Set(
        [...accountIds.values()].filter((id) => id !== null),
      ).size,
      syncedAt: syncedAt.toISOString(),
    };
  }, BATCH_TRANSACTION);
}

async function replaceEnrichmentSplitsTx(params: {
  readonly tx: FinancePrismaTx;
  readonly existing: {
    readonly id: string;
    readonly accountId: string;
    readonly date: Date;
    readonly amountCents: bigint;
    readonly dedupHash: string;
  };
  readonly proposal: EnrichmentProposal;
  readonly reconciled: readonly bigint[];
}): Promise<void> {
  const { tx, existing, proposal, reconciled } = params;
  const splitProposals = proposal.splits ?? [];
  await tx.transaction.deleteMany({
    where: { parentTransactionId: existing.id },
  });
  const signMultiplier = existing.amountCents < 0n ? -1n : 1n;
  for (let i = 0; i < splitProposals.length; i += 1) {
    const split = splitProposals[i];
    const cents = reconciled[i];
    if (split === undefined || cents === undefined) continue;
    const splitCatName =
      split.category ?? proposal.proposedCategory ?? "Uncategorized";
    const splitCatId = await resolveCategoryId(tx, splitCatName);
    await tx.transaction.create({
      data: {
        accountId: existing.accountId,
        categoryId: splitCatId,
        parentTransactionId: existing.id,
        date: existing.date,
        amountCents: cents * signMultiplier,
        merchantName: split.label,
        dedupHash: `${existing.dedupHash}:enrich-split:${String(i)}`,
        externalRefs: { splitId: `${existing.id}-split-${String(i)}` },
      },
    });
  }
}

async function applySingleEnrichmentTx(
  tx: FinancePrismaTx,
  proposal: EnrichmentProposal,
  now: Date,
): Promise<boolean> {
  const existing = await tx.transaction.findUnique({
    where: { id: proposal.transactionId },
    include: TX_INCLUDE,
  });
  if (existing === null) return false;

  const categoryId =
    proposal.proposedCategory === undefined
      ? existing.categoryId
      : await resolveCategoryId(tx, proposal.proposedCategory);

  const reconciled = reconcileSplitCents(
    absCents(existing.amountCents),
    proposal.splits ?? [],
  );
  const hasSplits = reconciled.length > 0;
  if (hasSplits) {
    await replaceEnrichmentSplitsTx({ tx, existing, proposal, reconciled });
  }

  const isAutoApproved = proposal.status === "auto_approved";
  const prevRefs = asJsonRecord(existing.externalRefs);
  const nextSourceTruth =
    prevRefs["sourceTruth"] === true || proposal.sourceTruth;

  await tx.transaction.update({
    where: { id: existing.id },
    data: {
      merchantName: proposal.proposedMerchant ?? existing.merchantName,
      categoryId,
      notes: proposal.note.length > 0 ? proposal.note : existing.notes,
      needsReview: !isAutoApproved,
      reviewedAt: isAutoApproved ? now : null,
      reviewedBy: isAutoApproved ? "enrichment:auto" : null,
      isSplitParent: hasSplits || existing.isSplitParent,
      externalRefs: mergeRefs(existing.externalRefs, {
        sourceTruth: nextSourceTruth,
        confidence: proposal.confidence,
        ...(proposal.vendor === null ? {} : { enrichedBy: proposal.vendor }),
      }),
    },
  });

  await tx.auditEvent.create({
    data: {
      actor: "enrichment",
      action: "transaction.enrich",
      entityType: "transaction",
      entityId: existing.id,
      after: {
        vendor: proposal.vendor,
        status: proposal.status,
        proposedCategory: proposal.proposedCategory ?? null,
        proposedMerchant: proposal.proposedMerchant ?? null,
        splitCount: reconciled.length,
      },
    },
  });
  return true;
}

export async function applyEnrichmentProposalsOp(
  prisma: FinancePrismaClient,
  now: Date,
  proposals: readonly EnrichmentProposal[],
): Promise<{ readonly appliedCount: number }> {
  if (proposals.length === 0) return { appliedCount: 0 };
  return prisma.$transaction(async (tx) => {
    let appliedCount = 0;
    for (const proposal of proposals) {
      if (await applySingleEnrichmentTx(tx, proposal, now)) {
        appliedCount += 1;
      }
    }
    return { appliedCount };
  }, BATCH_TRANSACTION);
}

export async function getMailboxCursorOp(
  prisma: FinancePrismaClient,
): Promise<number> {
  const latest = await prisma.auditEvent.findFirst({
    where: { entityType: "mailbox_cursor", entityId: "default" },
    orderBy: { createdAt: "desc" },
  });
  const raw = asJsonRecord(latest?.after)["cursor"];
  return typeof raw === "number" && Number.isInteger(raw) && raw >= 0 ? raw : 0;
}

export async function setMailboxCursorOp(
  prisma: FinancePrismaClient,
  cursor: number,
  now: Date,
): Promise<number> {
  const current = await getMailboxCursorOp(prisma);
  const next = Math.max(current, Math.max(0, Math.trunc(cursor)));
  await prisma.auditEvent.create({
    data: {
      actor: "mailbox",
      action: "mailbox.cursor_advance",
      entityType: "mailbox_cursor",
      entityId: "default",
      before: { cursor: current },
      after: { cursor: next, updatedAt: now.toISOString() },
    },
  });
  return next;
}
