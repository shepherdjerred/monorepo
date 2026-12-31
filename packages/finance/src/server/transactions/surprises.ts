/** The unusual things about ledger rows, against everything before them. */

import {
  findSurprises,
  type Surprise,
} from "@shepherdjerred/finance/engine/surprise.ts";
import {
  centsToDollars,
  formatFullDate,
} from "@shepherdjerred/finance/server/prisma-store-mappers.ts";
import type {
  FinancePrismaClient,
  PrismaTransactionWithRelations,
} from "@shepherdjerred/finance/server/prisma-store-types.ts";

/** A `Surprise` in dollars, for the page to put into words. */
export type SurpriseView =
  | {
      readonly kind: "duplicate";
      readonly otherId: string;
      readonly otherDate: string;
    }
  | { readonly kind: "price_rise"; readonly from: number; readonly to: number }
  | { readonly kind: "larger"; readonly usual: number }
  | { readonly kind: "first_time" };

function toView(surprise: Surprise): SurpriseView {
  switch (surprise.kind) {
    case "duplicate":
    case "first_time":
      return surprise;
    case "price_rise":
      return {
        kind: surprise.kind,
        from: centsToDollars(surprise.fromCents),
        to: centsToDollars(surprise.toCents),
      };
    case "larger":
      return {
        kind: surprise.kind,
        usual: centsToDollars(surprise.usualCents),
      };
  }
}

export type Judged = {
  readonly surprises: readonly Surprise[];
  readonly views: readonly SurpriseView[];
};

const NOTHING: Judged = { surprises: [], views: [] };

export type Ledger = {
  /** Whole purchases that count somewhere, oldest first. */
  readonly rows: readonly PrismaTransactionWithRelations[];
  readonly judge: (ids: Iterable<string>) => (id: string) => Judged;
};

export async function loadLedger(prisma: FinancePrismaClient): Promise<Ledger> {
  const found = await prisma.transaction.findMany({
    where: {
      isHidden: false,
      parentTransactionId: null,
      account: { status: { not: "excluded" } },
    },
    include: { category: true },
  });
  const rows = found.toSorted(
    (a, b) =>
      a.date.getTime() - b.date.getTime() ||
      a.createdAt.getTime() - b.createdAt.getTime() ||
      a.id.localeCompare(b.id),
  );
  return {
    rows,
    judge(ids) {
      const judged = findSurprises(
        rows.map((row) => ({
          id: row.id,
          accountId: row.accountId,
          date: formatFullDate(row.date),
          amountCents: row.amountCents,
          merchantName: row.merchantName,
          isMove: row.isTransfer || row.category?.type === "transfer",
        })),
        new Set(ids),
      );
      return (id) => {
        const surprises = judged.get(id);
        return surprises === undefined
          ? NOTHING
          : { surprises, views: surprises.map((item) => toView(item)) };
      };
    },
  };
}
