/**
 * Only the items of a split purchase count, so they have to follow it when its
 * source moves it to another day or changes its amount.
 */

import type { Prisma } from "#generated/prisma/client.ts";
import { sumCents } from "@shepherdjerred/finance/engine/money.ts";
import type { GroomingRecord } from "./grooming/types.ts";
import {
  asJsonRecord,
  centsToDollars,
  UNCATEGORIZED,
} from "./prisma-store-mappers.ts";
import type {
  FinancePrismaTx,
  PrismaTransactionWithRelations,
} from "./prisma-store-types.ts";

/** Marks a row that only a person can settle; no rule or model files it. */
const FOR_A_PERSON = "forAPerson";

export function isForAPerson(externalRefs: unknown): boolean {
  return asJsonRecord(externalRefs)[FOR_A_PERSON] === true;
}

function inDollars(cents: bigint): string {
  return `$${Math.abs(centsToDollars(cents)).toFixed(2)}`;
}

type Followed = {
  readonly changes: {
    readonly isSplitParent?: boolean;
    readonly needsReview?: boolean;
    readonly reviewedAt?: null;
    readonly reviewedBy?: null;
    readonly notes?: string;
  };
  readonly refs: Prisma.InputJsonObject;
};

/**
 * Nobody but a person can say which item a changed amount belongs to. The
 * purchase counts whole again until they do, and its note keeps the items.
 */
export async function moveItems(
  tx: FinancePrismaTx,
  row: PrismaTransactionWithRelations,
  next: { readonly amountCents: bigint; readonly date: Date },
): Promise<Followed> {
  const items = row.splitChildren ?? [];
  if (!row.isSplitParent) return { changes: {}, refs: {} };
  if (sumCents(items.map((item) => item.amountCents)) === next.amountCents) {
    await tx.transaction.updateMany({
      where: { parentTransactionId: row.id },
      data: { date: next.date },
    });
    return { changes: {}, refs: {} };
  }

  await tx.transaction.deleteMany({ where: { parentTransactionId: row.id } });
  const list = items
    .map(
      (item) =>
        `${item.merchantName} ${inDollars(item.amountCents)} (${item.category?.name ?? UNCATEGORIZED})`,
    )
    .join(", ");
  const reason = `The amount changed from ${inDollars(row.amountCents)} to ${inDollars(next.amountCents)}, so its items no longer add up. The note lists them.`;
  const record: GroomingRecord = {
    tier: null,
    confidence: 0,
    reason,
    suggestedCategory: null,
    fingerprint: null,
  };
  const note = `Items before the amount changed: ${list}`;
  return {
    changes: {
      isSplitParent: false,
      needsReview: true,
      reviewedAt: null,
      reviewedBy: null,
      notes:
        row.notes === null || row.notes === "" ? note : `${row.notes}\n${note}`,
    },
    refs: { grooming: record, [FOR_A_PERSON]: true },
  };
}
