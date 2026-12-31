/**
 * Two writers can read the same row and each write what they decided, so the
 * later one undoes the earlier. A writer that decides from a row's state locks
 * it first and reads it after: whoever else wants it waits, then sees this
 * decision. Rows are locked in one order, so two batches cannot block each
 * other.
 */

import type { Account as PrismaAccount } from "#generated/prisma/client.ts";
import {
  type FinancePrismaTx,
  type PrismaTransactionWithRelations,
  TX_INCLUDE,
} from "./prisma-store-types.ts";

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

export async function lockAccount(
  tx: FinancePrismaTx,
  id: string,
): Promise<PrismaAccount | null> {
  if (tx.$queryRaw !== undefined) {
    await tx.$queryRaw`
      SELECT "id" FROM "accounts" WHERE "id" = ${id} FOR UPDATE
    `;
  }
  return tx.account.findFirst({ where: { id } });
}
