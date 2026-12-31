/**
 * Two writers can read the same row and each write what they decided, so the
 * later one undoes the earlier. A writer that decides from a row's state locks
 * it first and reads it after: whoever else wants it waits, then sees this
 * decision.
 *
 * Everyone locks in one order, or two writers could each hold what the other
 * waits for: connections, then accounts by id, then purchases by id.
 */

import type { Account as PrismaAccount } from "#generated/prisma/client.ts";
import {
  type FinancePrismaTx,
  type PrismaTransactionWithRelations,
  TX_INCLUDE,
} from "./prisma-store-types.ts";

const ALWAYS = {
  from: new Date("1900-01-01T00:00:00.000Z"),
  to: new Date("9999-12-31T00:00:00.000Z"),
};

/** Whole purchases; the items of one belong to whoever holds the purchase. */
export async function lockTransactions(
  tx: FinancePrismaTx,
  ids: readonly string[],
): Promise<ReadonlyMap<string, PrismaTransactionWithRelations>> {
  // The in-memory database has one writer, so it has nothing to lock.
  if (tx.$queryRaw !== undefined) {
    await tx.$queryRaw`
      SELECT "id" FROM "transactions"
      WHERE "id" = ANY(${ids})
      ORDER BY "id"
      FOR UPDATE
    `;
  }
  const rows = await tx.transaction.findMany({
    where: { id: { in: [...ids] } },
    include: TX_INCLUDE,
  });
  return new Map(rows.map((row) => [row.id, row]));
}

/** Every whole purchase of these accounts, or those between two days. */
export async function lockPurchasesOf(
  tx: FinancePrismaTx,
  accountIds: readonly string[],
  days: { readonly from: Date; readonly to: Date } = ALWAYS,
): Promise<void> {
  if (tx.$queryRaw === undefined) return;
  await tx.$queryRaw`
    SELECT "id" FROM "transactions"
    WHERE "account_id" = ANY(${accountIds})
      AND "parent_transaction_id" IS NULL
      AND "date" BETWEEN ${days.from}::date AND ${days.to}::date
    ORDER BY "id"
    FOR UPDATE
  `;
}

/** Not `FOR UPDATE`: adding a purchase to the account need not wait. */
export async function lockAccounts(
  tx: FinancePrismaTx,
  ids: readonly string[],
): Promise<void> {
  if (tx.$queryRaw === undefined) return;
  await tx.$queryRaw`
    SELECT "id" FROM "accounts"
    WHERE "id" = ANY(${ids})
    ORDER BY "id"
    FOR NO KEY UPDATE
  `;
}

export async function lockAccount(
  tx: FinancePrismaTx,
  id: string,
): Promise<PrismaAccount | null> {
  await lockAccounts(tx, [id]);
  return tx.account.findFirst({ where: { id } });
}

/** For an edit that also changes the balance of the purchases' accounts. */
export async function lockTransactionsAndAccounts(
  tx: FinancePrismaTx,
  ids: readonly string[],
): Promise<ReadonlyMap<string, PrismaTransactionWithRelations>> {
  const rows = await tx.transaction.findMany({
    where: { id: { in: [...ids] } },
  });
  await lockAccounts(tx, [...new Set(rows.map((row) => row.accountId))]);
  return lockTransactions(tx, ids);
}
