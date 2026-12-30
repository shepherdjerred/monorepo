import { absCents, sumCents } from "@shepherdjerred/finance/engine/money.ts";
import {
  centsToDollars,
  dollarsToCents,
  mapTransaction,
} from "./prisma-store-mappers.ts";
import {
  TX_INCLUDE,
  type FinancePrismaClient,
  type FinancePrismaTx,
  type UndoEntry,
} from "./prisma-store-types.ts";
import type {
  Transaction,
  TransactionSplit,
  WalletFeedEvent,
} from "./types.ts";

export async function approveTransactionOp(
  prisma: FinancePrismaClient,
  undoStack: UndoEntry[],
  now: Date,
  id: string,
): Promise<{
  readonly transaction: Transaction;
  readonly nextPendingId: string | null;
}> {
  const existing = await prisma.transaction.findUnique({
    where: { id },
    include: TX_INCLUDE,
  });
  if (existing === null) throw new Error(`Transaction not found: ${id}`);

  let updated = existing;
  if (existing.needsReview) {
    undoStack.push({ ids: [existing.id], prevStatus: "review" });
    updated = await prisma.$transaction(async (tx) => {
      const nextRow = await tx.transaction.update({
        where: { id },
        data: { needsReview: false, reviewedAt: now, reviewedBy: "workbench" },
        include: TX_INCLUDE,
      });
      await tx.auditEvent.create({
        data: {
          actor: "workbench",
          action: "transaction.approve",
          entityType: "transaction",
          entityId: id,
          before: { needsReview: true },
          after: { needsReview: false },
        },
      });
      return nextRow;
    });
  }

  const nextPending = await prisma.transaction.findFirst({
    where: { needsReview: true, isHidden: false, parentTransactionId: null },
    orderBy: { date: "desc" },
  });
  return {
    transaction: mapTransaction(updated),
    nextPendingId: nextPending?.id ?? null,
  };
}

export async function undoLastActionOp(
  prisma: FinancePrismaClient,
  undoStack: UndoEntry[],
): Promise<{
  readonly revertedIds: readonly string[];
  readonly focusId: string | null;
}> {
  const last = undoStack.pop();
  if (last === undefined) return { revertedIds: [], focusId: null };

  await prisma.$transaction(async (tx) => {
    for (const id of last.ids) {
      await tx.transaction.update({
        where: { id },
        data: {
          needsReview: last.prevStatus === "review",
          reviewedAt: null,
          reviewedBy: null,
        },
      });
      await tx.auditEvent.create({
        data: {
          actor: "workbench",
          action: "transaction.undo",
          entityType: "transaction",
          entityId: id,
          after: { status: last.prevStatus },
        },
      });
    }
  });
  return { revertedIds: last.ids, focusId: last.ids[0] ?? null };
}

export async function flagTransactionForReviewOp(
  prisma: FinancePrismaClient,
  id: string,
): Promise<{ readonly transaction: Transaction }> {
  const existing = await prisma.transaction.findUnique({
    where: { id },
    include: TX_INCLUDE,
  });
  if (existing === null) throw new Error(`Transaction not found: ${id}`);

  const updated = await prisma.$transaction(async (tx) => {
    const nextRow = await tx.transaction.update({
      where: { id },
      data: { needsReview: true, reviewedAt: null, reviewedBy: null },
      include: TX_INCLUDE,
    });
    await tx.auditEvent.create({
      data: {
        actor: "workbench",
        action: "transaction.flag_review",
        entityType: "transaction",
        entityId: id,
        after: { needsReview: true },
      },
    });
    return nextRow;
  });
  return { transaction: mapTransaction(updated) };
}

export async function saveTransactionSplitsOp(
  prisma: FinancePrismaClient,
  id: string,
  splits: readonly TransactionSplit[],
): Promise<{ readonly transaction: Transaction }> {
  const existing = await prisma.transaction.findUnique({
    where: { id },
    include: TX_INCLUDE,
  });
  if (existing === null) throw new Error(`Transaction not found: ${id}`);

  const targetAbsCents = absCents(existing.amountCents);
  const splitCentsList = splits.map((s) => dollarsToCents(s.amount));
  const sumSplitCents = sumCents(splitCentsList);
  if (absCents(targetAbsCents - sumSplitCents) > 0n) {
    throw new Error(
      `Split sum ($${centsToDollars(sumSplitCents).toFixed(2)}) must equal transaction total ($${centsToDollars(targetAbsCents).toFixed(2)})`,
    );
  }

  const signMultiplier = existing.amountCents < 0n ? -1n : 1n;
  const updated = await prisma.$transaction(async (tx) => {
    await tx.transaction.deleteMany({ where: { parentTransactionId: id } });
    const defaultGroup = await tx.categoryGroup.upsert({
      where: { name: "Expenses" },
      update: {},
      create: { name: "Expenses", type: "expense" },
    });

    for (let i = 0; i < splits.length; i += 1) {
      const split = splits[i];
      const cents = splitCentsList[i];
      if (split === undefined || cents === undefined) continue;
      const category = await tx.category.upsert({
        where: { name: split.category },
        update: {},
        create: {
          name: split.category,
          groupId: defaultGroup.id,
          type: "expense",
        },
      });
      await tx.transaction.create({
        data: {
          accountId: existing.accountId,
          categoryId: category.id,
          parentTransactionId: existing.id,
          date: existing.date,
          amountCents: cents * signMultiplier,
          merchantName: split.item,
          dedupHash: `${existing.dedupHash}:split:${String(i)}`,
          externalRefs: { sku: split.sku, splitId: split.id },
        },
      });
    }

    const parent = await tx.transaction.update({
      where: { id },
      data: { isSplitParent: true },
      include: TX_INCLUDE,
    });
    await tx.auditEvent.create({
      data: {
        actor: "workbench",
        action: "transaction.save_splits",
        entityType: "transaction",
        entityId: id,
        after: { splitCount: splits.length },
      },
    });
    return parent;
  });

  return { transaction: mapTransaction(updated) };
}

export async function approveHighConfidenceOp(
  prisma: FinancePrismaClient,
  undoStack: UndoEntry[],
  now: Date,
  minConfidence = 0.95,
): Promise<{
  readonly approvedIds: readonly string[];
  readonly count: number;
}> {
  const rows = await prisma.transaction.findMany({
    where: {
      isHidden: false,
      parentTransactionId: null,
      needsReview: true,
    },
    include: TX_INCLUDE,
  });
  const targetIds = rows
    .filter((row) => mapTransaction(row).confidence >= minConfidence)
    .map((row) => row.id);
  if (targetIds.length === 0) return { approvedIds: [], count: 0 };

  undoStack.push({ ids: targetIds, prevStatus: "review" });
  await prisma.$transaction(async (tx) => {
    for (const txId of targetIds) {
      await tx.transaction.update({
        where: { id: txId },
        data: {
          needsReview: false,
          reviewedAt: now,
          reviewedBy: "workbench:bulk",
        },
      });
    }
    await tx.auditEvent.create({
      data: {
        actor: "workbench",
        action: "transaction.approve_high_confidence",
        entityType: "transaction",
        entityId: targetIds[0] ?? "bulk",
        after: { approvedIds: targetIds, minConfidence },
      },
    });
  });

  return { approvedIds: targetIds, count: targetIds.length };
}

async function resolveWalletFeedAccount(
  tx: FinancePrismaTx,
  accountRef: string | undefined,
) {
  const normalized = accountRef?.replaceAll(/\s+/gu, " ").trim();
  const ref =
    normalized === undefined || normalized === "" ? undefined : normalized;
  if (ref === undefined) {
    const defaultCard = await tx.account.findFirst({
      where: { name: "Apple Card" },
    });
    if (defaultCard !== null) return defaultCard;
  } else {
    const existing =
      (await tx.account.findFirst({ where: { id: ref } })) ??
      (await tx.account.findFirst({ where: { name: ref } }));
    if (existing !== null) return existing;
  }

  const accountName = ref ?? "Apple Card";
  const lower = accountName.toLowerCase();
  const isCashOrSavings = lower.includes("cash") || lower.includes("saving");
  const accountType = lower.includes("saving")
    ? "savings"
    : lower.includes("cash")
      ? "checking"
      : "credit_card";
  return tx.account.create({
    data: {
      name: accountName,
      type: accountType,
      isAsset: isCashOrSavings,
      externalRefs: {
        connector: "WalletFeed HMAC",
        tier: "Tier 1",
        cred: "Class 0",
        rescued: true,
        tag: "WF",
      },
    },
  });
}

async function resolveWalletFeedCategory(
  tx: FinancePrismaTx,
  categoryName: string,
): Promise<string> {
  const group = await tx.categoryGroup.upsert({
    where: { name: "Expenses" },
    update: {},
    create: { name: "Expenses", type: "expense" },
  });
  const cat = await tx.category.upsert({
    where: { name: categoryName },
    update: {},
    create: { name: categoryName, groupId: group.id, type: "expense" },
  });
  return cat.id;
}

export async function updateWalletFeedTx(
  tx: FinancePrismaTx,
  existingId: string,
  event: WalletFeedEvent,
  now: Date,
): Promise<string> {
  const categoryId =
    event.category === undefined
      ? undefined
      : await resolveWalletFeedCategory(tx, event.category);
  const parsedDate = new Date(event.occurredAt);
  const txDate = Number.isNaN(parsedDate.getTime()) ? now : parsedDate;
  const amountCents = dollarsToCents(event.amount);

  await tx.transaction.update({
    where: { id: existingId },
    data: {
      merchantName: event.merchant,
      amountCents,
      date: txDate,
      ...(categoryId === undefined ? {} : { categoryId }),
    },
  });
  await tx.auditEvent.create({
    data: {
      actor: "walletfeed",
      action: "transaction.update_walletfeed",
      entityType: "transaction",
      entityId: existingId,
      after: {
        merchant: event.merchant,
        amountCents: amountCents.toString(),
      },
    },
  });
  return existingId;
}

export async function ingestWalletFeedTx(
  tx: FinancePrismaTx,
  event: WalletFeedEvent,
  dedupHash: string,
  now: Date,
): Promise<string> {
  const targetAccount = await resolveWalletFeedAccount(tx, event.accountId);
  const categoryId =
    event.category === undefined
      ? null
      : await resolveWalletFeedCategory(tx, event.category);

  const parsedDate = new Date(event.occurredAt);
  const txDate = Number.isNaN(parsedDate.getTime()) ? now : parsedDate;
  const row = await tx.transaction.create({
    data: {
      accountId: targetAccount.id,
      categoryId,
      date: txDate,
      amountCents: dollarsToCents(event.amount),
      merchantName: event.merchant,
      notes: "Ingested live via signed WalletFeed HMAC webhook.",
      needsReview: true,
      dedupHash,
      externalRefs: {
        source: "WalletFeed",
        walletFeedId: event.id,
        sourceTruth: true,
        confidence: 0.96,
      },
    },
  });
  await tx.auditEvent.create({
    data: {
      actor: "walletfeed",
      action: "transaction.ingest_walletfeed",
      entityType: "transaction",
      entityId: row.id,
      after: {
        merchant: event.merchant,
        amountCents: dollarsToCents(event.amount).toString(),
      },
    },
  });
  return row.id;
}
