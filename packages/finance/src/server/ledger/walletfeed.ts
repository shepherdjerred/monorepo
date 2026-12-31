/** Turns WalletFeed's signed pushes into ledger rows and estimated balances. */

import {
  dollarsToCents,
  formatFullDate,
} from "@shepherdjerred/finance/server/prisma-store-mappers.ts";
import type {
  FinancePrismaTx,
  PrismaTransactionWithRelations,
} from "@shepherdjerred/finance/server/prisma-store-types.ts";
import {
  lockAccount,
  lockTransactionsAndAccounts,
} from "@shepherdjerred/finance/server/row-lock.ts";
import { moveItems } from "@shepherdjerred/finance/server/split-items.ts";
import type { WalletFeedEvent } from "@shepherdjerred/finance/server/types.ts";
import { followMerge } from "./account-links.ts";
import { resolveCategoryId } from "./categories.ts";
import { recordPush } from "./connections.ts";
import { ledgerDay } from "./date.ts";
import { refreshEstimatedBalance } from "./estimates.ts";
import { ingestTransactions } from "./ingest.ts";
import { NEW_ACCOUNT_REASON } from "./source-health.ts";
import { mergeRefs } from "./source-refs.ts";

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
    if (defaultCard !== null) return followMerge(tx, defaultCard);
  } else {
    const existing =
      (await tx.account.findFirst({ where: { id: ref } })) ??
      (await tx.account.findFirst({ where: { name: ref } }));
    if (existing !== null) return followMerge(tx, existing);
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
      status: "excluded",
      statusReason: NEW_ACCOUNT_REASON,
      externalRefs: {
        connector: "WalletFeed",
      },
    },
  });
}

/** The event's calendar day; a bare date is already one. */
function walletFeedDate(occurredAt: string, now: Date): string {
  if (/^\d{4}-\d{2}-\d{2}$/u.test(occurredAt)) return occurredAt;
  const parsed = new Date(occurredAt);
  return formatFullDate(
    ledgerDay(Number.isNaN(parsed.getTime()) ? now : parsed),
  );
}

/**
 * Whether somebody has filed it. Flagging it, or a changed amount, sends it
 * back to Review, but does not take their choice of category away.
 */
async function isFiled(
  tx: FinancePrismaTx,
  row: PrismaTransactionWithRelations,
): Promise<boolean> {
  if (row.reviewedAt !== null) return true;
  const decision = await tx.auditEvent.findFirst({
    where: {
      entityType: "transaction",
      entityId: row.id,
      action: { in: ["transaction.set_category", "transaction.approve"] },
    },
    orderBy: { createdAt: "desc" },
  });
  return decision !== null;
}

export async function updateWalletFeedTx(
  tx: FinancePrismaTx,
  existingId: string,
  event: WalletFeedEvent,
  now: Date,
): Promise<string> {
  await recordPush(tx, "walletfeed", now);
  const rows = await lockTransactionsAndAccounts(tx, [existingId]);
  const row = rows.get(existingId);
  if (row === undefined) throw new Error(`No transaction ${existingId}`);
  const categoryId =
    event.category === undefined || (await isFiled(tx, row))
      ? undefined
      : await resolveCategoryId(tx, event.category);
  const txDate = new Date(
    `${walletFeedDate(event.occurredAt, now)}T00:00:00.000Z`,
  );
  const amountCents = dollarsToCents(event.amount);

  const { changes, refs } = await moveItems(tx, row, {
    amountCents,
    date: txDate,
  });
  const updated = await tx.transaction.update({
    where: { id: existingId },
    data: {
      merchantName: event.merchant,
      amountCents,
      date: txDate,
      ...(categoryId === undefined ? {} : { categoryId }),
      ...changes,
      externalRefs: mergeRefs(row.externalRefs, refs),
    },
  });
  await refreshEstimatedBalance(tx, updated.accountId, now);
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
  const connectionId = await recordPush(tx, "walletfeed", now);
  await lockAccount(tx, targetAccount.id);
  if (targetAccount.connectionId === null) {
    await tx.account.update({
      where: { id: targetAccount.id },
      data: { connectionId },
    });
  }
  const amountCents = dollarsToCents(event.amount);
  const [row] = await ingestTransactions(tx, [
    {
      source: "walletfeed",
      sourceId: event.id,
      accountId: targetAccount.id,
      date: walletFeedDate(event.occurredAt, now),
      amountCents,
      merchantName: event.merchant,
      originalStatement: null,
      category: event.category,
      pending: false,
      dedupHash,
      refs: {
        source: "WalletFeed",
        walletFeedId: event.id,
        sourceTruth: true,
        confidence: 0.96,
      },
    },
  ]);
  if (row === undefined) throw new Error("The push was not recorded");
  if (row.matched.length === 1 && event.isUpdate === true) {
    return updateWalletFeedTx(tx, row.id, event, now);
  }
  // Only a person can say which item a changed total belongs to.
  const held = row.matched.reduce((sum, part) => sum + part.amountCents, 0n);
  if (held !== amountCents && row.matched.length > 1) {
    for (const part of row.matched) {
      await tx.transaction.update({
        where: { id: part.id },
        data: { needsReview: true },
      });
    }
  }
  await refreshEstimatedBalance(tx, targetAccount.id, now);
  await tx.auditEvent.create({
    data: {
      actor: "walletfeed",
      action: "transaction.ingest_walletfeed",
      entityType: "transaction",
      entityId: row.id,
      after: {
        merchant: event.merchant,
        amountCents: amountCents.toString(),
      },
    },
  });
  return row.id;
}
