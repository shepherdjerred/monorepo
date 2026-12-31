/** Marks both sides of a card payment as a transfer. */

import { readsAsPayment } from "@shepherdjerred/finance/engine/flows.ts";
import {
  pairCardPayments,
  type PaymentCandidate,
} from "@shepherdjerred/finance/engine/matching.ts";
import { formatFullDate } from "@shepherdjerred/finance/server/prisma-store-mappers.ts";
import type {
  FinancePrismaTx,
  PrismaTransactionWithRelations,
} from "@shepherdjerred/finance/server/prisma-store-types.ts";
import { lockTransactions } from "@shepherdjerred/finance/server/row-lock.ts";
import { isSameState } from "@shepherdjerred/finance/server/transactions/undo-log.ts";
import { resolveCategoryId } from "./categories.ts";
import { accountKind } from "./flows.ts";

/** Covers every month the twelve-month averages read. */
const LOOKBACK_DAYS = 400;
const CARD_PAYMENT = "Credit Card Payment";

function toCandidate(row: PrismaTransactionWithRelations): PaymentCandidate {
  if (row.account === null || row.account === undefined) {
    throw new Error(`Transaction ${row.id} has no account`);
  }
  const kind = accountKind(row.account.type);
  const category = row.category?.name ?? "Uncategorized";
  // Without the wording, an uncategorized credit may be a refund.
  const isLikelyPayment =
    category === "Uncategorized" &&
    readsAsPayment(`${row.merchantName} ${row.originalStatement ?? ""}`);
  return {
    id: row.id,
    accountId: row.accountId,
    date: formatFullDate(row.date),
    amountCents: row.amountCents,
    accountKind: kind === "bank" || kind === "card" ? kind : "other",
    mayBePayment:
      row.isTransfer || row.category?.type === "transfer" || isLikelyPayment,
    isUnsorted: category === "Uncategorized" && row.reviewedAt === null,
  };
}

/** Returns how many rows changed. */
export async function markCardPayments(
  tx: FinancePrismaTx,
  today: Date,
): Promise<number> {
  const rows = await tx.transaction.findMany({
    where: {
      isHidden: false,
      parentTransactionId: null,
      isSplitParent: false,
      account: { status: { not: "excluded" } },
      date: { gte: new Date(today.getTime() - LOOKBACK_DAYS * 86_400_000) },
    },
    include: { account: true, category: true },
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  const pairs = pairCardPayments(
    rows
      .filter((row) => row.flowOverride === null)
      .map((row) => toCandidate(row)),
  );

  const held = await lockTransactions(
    tx,
    pairs
      .flatMap((pair) => [pair.bankId, pair.cardId])
      .filter((id) => byId.get(id)?.isTransfer === false),
  );
  let changed = 0;
  for (const [id, row] of held) {
    const seen = byId.get(id);
    // Somebody decided something about it since it was read.
    if (seen === undefined || !isSameState(row, seen)) continue;
    await tx.transaction.update({
      where: { id },
      data: {
        isTransfer: true,
        categoryId: await resolveCategoryId(tx, CARD_PAYMENT),
      },
    });
    await tx.auditEvent.create({
      data: {
        actor: "ledger",
        action: "transaction.mark_card_payment",
        entityType: "transaction",
        entityId: id,
        before: { category: row.category?.name ?? null, isTransfer: false },
        after: { category: CARD_PAYMENT, isTransfer: true },
      },
    });
    changed += 1;
  }
  return changed;
}
