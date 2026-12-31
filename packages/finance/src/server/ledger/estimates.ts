/**
 * Apple accounts send purchases but no balance. Their balance is the last one
 * known for certain plus everything recorded since.
 */

import type { FinancePrismaTx } from "@shepherdjerred/finance/server/prisma-store-types.ts";
import { signedBalanceCents } from "@shepherdjerred/finance/engine/net-worth.ts";
import { lockAccount } from "@shepherdjerred/finance/server/row-lock.ts";
import { ledgerDay } from "./date.ts";

export const ESTIMATED_SOURCE = "estimated";

export async function refreshEstimatedBalance(
  tx: FinancePrismaTx,
  accountId: string,
  now: Date,
): Promise<void> {
  const account = await tx.account.findFirst({ where: { id: accountId } });
  if (typeof account?.connectionId !== "string") return;
  const connection = await tx.syncConnection.findFirst({
    where: { id: account.connectionId },
  });
  if (connection?.provider !== "walletfeed") return;
  // A balance typed in while this one is worked out must not be lost.
  await lockAccount(tx, accountId);

  const snapshots = await tx.balanceSnapshot.findMany({
    where: { accountId },
    orderBy: { asOfDate: "desc" },
  });
  const known = snapshots.find((row) => row.source !== ESTIMATED_SOURCE);
  if (known === undefined) return;

  const rows = await tx.transaction.findMany({
    where: {
      accountId,
      parentTransactionId: null,
      isHidden: false,
      date: { gte: known.asOfDate },
    },
  });
  // On the day itself, only rows recorded after the balance was are missing.
  const since = rows.filter(
    (row) =>
      row.date.getTime() > known.asOfDate.getTime() ||
      row.createdAt.getTime() > known.createdAt.getTime(),
  );
  const balanceCents = since.reduce(
    (total, row) => total + row.amountCents,
    signedBalanceCents(account, known.balanceCents),
  );
  await tx.account.update({ where: { id: accountId }, data: { balanceCents } });

  const today = ledgerDay(now);
  // Never replace the known balance with an estimate built on it.
  if (today.getTime() <= known.asOfDate.getTime()) return;
  await tx.balanceSnapshot.upsert({
    where: { accountId_asOfDate: { accountId, asOfDate: today } },
    update: { balanceCents, source: ESTIMATED_SOURCE },
    create: {
      accountId,
      asOfDate: today,
      balanceCents,
      source: ESTIMATED_SOURCE,
    },
  });
}
