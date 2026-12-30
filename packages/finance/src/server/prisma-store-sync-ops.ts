import type {
  ConnectorSyncResult,
  NormalizedAccount,
  NormalizedTransaction,
} from "@shepherdjerred/finance/connectors/ports/types.ts";
import { absCents } from "@shepherdjerred/finance/engine/money.ts";
import type { EnrichmentProposal } from "@shepherdjerred/finance/enrichment/types.ts";
import type { ConnectorIngestSummary } from "./demo-store-sync-ops.ts";
import {
  isAssetAccountType,
  mapNormalizedAccountType,
  reconcileSplitCents,
} from "./enrichment-apply-helpers.ts";
import { asJsonRecord, inferCategoryType } from "./prisma-store-mappers.ts";
import {
  TX_INCLUDE,
  type FinancePrismaClient,
  type FinancePrismaTx,
} from "./prisma-store-types.ts";

function parseDateOrFallback(iso: string, fallback: Date): Date {
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? fallback : parsed;
}

async function upsertPrismaAccount(
  tx: FinancePrismaTx,
  acc: NormalizedAccount,
  connector: string,
  syncedAt: Date,
): Promise<string> {
  const prismaType = mapNormalizedAccountType(acc.type);
  const isAsset = isAssetAccountType(acc.type);
  const balanceCents = BigInt(acc.balance.currentCents);

  const existing =
    (await tx.account.findFirst({ where: { externalId: acc.externalId } })) ??
    (await tx.account.findFirst({ where: { name: acc.name } }));

  const keepExistingType =
    existing !== null && existing.type !== "other" && prismaType === "other";

  const saved =
    existing === null
      ? await tx.account.create({
          data: {
            name: acc.name,
            type: prismaType,
            isAsset,
            balanceCents,
            externalId: acc.externalId,
            institutionName: acc.institutionName,
            mask: acc.mask ?? null,
            lastSyncedAt: syncedAt,
            externalRefs: { connector, adapterKey: acc.adapterKey },
          },
        })
      : await tx.account.update({
          where: { id: existing.id },
          data: {
            type: keepExistingType ? existing.type : prismaType,
            isAsset: keepExistingType ? existing.isAsset : isAsset,
            balanceCents,
            externalId: acc.externalId,
            institutionName: acc.institutionName,
            mask: acc.mask ?? null,
            lastSyncedAt: syncedAt,
          },
        });

  const asOfDate = parseDateOrFallback(acc.balance.asOf, syncedAt);
  await tx.balanceSnapshot.upsert({
    where: { accountId_asOfDate: { accountId: saved.id, asOfDate } },
    update: { balanceCents, source: connector },
    create: { accountId: saved.id, asOfDate, balanceCents, source: connector },
  });
  return saved.id;
}

async function resolveCategoryId(
  tx: FinancePrismaTx,
  categoryName: string,
  amountCents: bigint,
): Promise<string> {
  const catType = inferCategoryType(categoryName, amountCents, false);
  const groupName = catType === "income" ? "Income" : "Expenses";
  const group = await tx.categoryGroup.upsert({
    where: { name: groupName },
    update: {},
    create: { name: groupName, type: catType },
  });
  const cat = await tx.category.upsert({
    where: { name: categoryName },
    update: {},
    create: { name: categoryName, groupId: group.id, type: catType },
  });
  return cat.id;
}

async function insertSyncedTransaction(params: {
  readonly tx: FinancePrismaTx;
  readonly item: NormalizedTransaction;
  readonly accountIdByExternal: Map<string, string>;
  readonly connector: string;
  readonly syncedAt: Date;
}): Promise<boolean> {
  const { tx, item, accountIdByExternal, connector, syncedAt } = params;
  const existing = await tx.transaction.findUnique({
    where: { dedupHash: item.dedupHash },
  });
  if (existing !== null) return false;

  let accountId = accountIdByExternal.get(item.accountExternalId);
  if (accountId === undefined) {
    const found = await tx.account.findFirst({
      where: { externalId: item.accountExternalId },
    });
    if (found === null) {
      const created = await tx.account.create({
        data: {
          name: item.accountExternalId,
          type: "other",
          isAsset: true,
          externalId: item.accountExternalId,
          lastSyncedAt: syncedAt,
          externalRefs: { connector, adapterKey: item.adapterKey },
        },
      });
      accountId = created.id;
    } else {
      accountId = found.id;
    }
    accountIdByExternal.set(item.accountExternalId, accountId);
  }

  const amountCents = BigInt(item.amountCents);
  const categoryId =
    item.category === undefined
      ? null
      : await resolveCategoryId(tx, item.category, amountCents);

  await tx.transaction.create({
    data: {
      accountId,
      categoryId,
      date: parseDateOrFallback(`${item.postedDate}T00:00:00.000Z`, syncedAt),
      amountCents,
      merchantName: item.merchantName,
      originalStatement: item.statementDescription,
      pending: item.pending,
      needsReview: true,
      dedupHash: item.dedupHash,
      externalRefs: {
        source: connector,
        externalId: item.externalId,
        adapterKey: item.adapterKey,
      },
    },
  });
  return true;
}

export async function ingestConnectorSyncResultOp(
  prisma: FinancePrismaClient,
  connector: string,
  result: ConnectorSyncResult,
  now: Date,
): Promise<ConnectorIngestSummary> {
  const syncedAt = parseDateOrFallback(result.syncedAt, now);

  return prisma.$transaction(async (tx) => {
    const accountIdByExternal = new Map<string, string>();
    const updatedBalanceAccounts = new Set<string>();

    for (const acc of result.accounts) {
      const accountId = await upsertPrismaAccount(tx, acc, connector, syncedAt);
      accountIdByExternal.set(acc.externalId, accountId);
      updatedBalanceAccounts.add(accountId);
    }

    for (const bal of result.balances) {
      let accountId = accountIdByExternal.get(bal.accountExternalId);
      if (accountId === undefined) {
        const foundAccount = await tx.account.findFirst({
          where: { externalId: bal.accountExternalId },
        });
        accountId = foundAccount?.id;
      }
      if (accountId === undefined) continue;
      const balanceCents = BigInt(bal.currentCents);
      const asOfDate = parseDateOrFallback(bal.asOf, syncedAt);
      await tx.account.update({
        where: { id: accountId },
        data: { balanceCents, lastSyncedAt: syncedAt },
      });
      await tx.balanceSnapshot.upsert({
        where: { accountId_asOfDate: { accountId, asOfDate } },
        update: { balanceCents, source: connector },
        create: {
          accountId,
          asOfDate,
          balanceCents,
          source: connector,
        },
      });
      updatedBalanceAccounts.add(accountId);
    }

    let transactionsIngested = 0;
    for (const item of result.transactions) {
      const inserted = await insertSyncedTransaction({
        tx,
        item,
        accountIdByExternal,
        connector,
        syncedAt,
      });
      if (inserted) transactionsIngested += 1;
    }

    await tx.syncConnection.updateMany({
      where: { provider: connector, status: { not: "archived" } },
      data: { lastSyncedAt: syncedAt },
    });

    return {
      transactionsIngested,
      balancesUpdated: updatedBalanceAccounts.size,
      syncedAt: syncedAt.toISOString(),
    };
  });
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
    const splitCatId = await resolveCategoryId(
      tx,
      splitCatName,
      cents * signMultiplier,
    );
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
      : await resolveCategoryId(
          tx,
          proposal.proposedCategory,
          existing.amountCents,
        );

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
      externalRefs: {
        sourceTruth: nextSourceTruth,
        confidence: proposal.confidence,
        ...(proposal.vendor === null ? {} : { source: proposal.vendor }),
      },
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
  });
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
