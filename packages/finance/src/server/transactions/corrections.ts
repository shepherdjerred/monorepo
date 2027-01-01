import { z } from "zod";
import { AUTO_REVIEWER } from "@shepherdjerred/finance/server/grooming/apply.ts";
import { resolveCategoryId } from "@shepherdjerred/finance/server/ledger/categories.ts";
import { spendingMatches } from "@shepherdjerred/finance/server/ledger/spending.ts";
import { mergeRefs } from "@shepherdjerred/finance/server/ledger/source-refs.ts";
import { lockTransactions } from "@shepherdjerred/finance/server/row-lock.ts";
import {
  BATCH_TRANSACTION,
  type FinancePrismaClient,
  type FinancePrismaTx,
  type PrismaTransactionWithRelations,
} from "@shepherdjerred/finance/server/prisma-store-types.ts";
import { TRPCError } from "@trpc/server";

const batch = { entityType: "spending_corrections", entityId: "latest" };
const Snapshot = z.object({
  at: z.iso.datetime(),
  changes: z.array(
    z.object({
      id: z.string(),
      categoryId: z.string().nullable(),
      reviewedBy: z.string().nullable(),
      reviewedAt: z.iso.datetime().nullable(),
      isTransfer: z.boolean(),
      needsReview: z.boolean(),
      target: z.string(),
    }),
  ),
});
async function latest(db: FinancePrismaTx) {
  const last = await db.auditEvent.findFirst({
    where: batch,
    orderBy: { createdAt: "desc" },
  });
  if (last === null || last.action === "spending.undo") return null;
  return { id: last.id, ...Snapshot.parse(last.after) };
}

async function apply(db: FinancePrismaTx, now: Date) {
  const rows = await db.transaction.findMany({
    where: {
      parentTransactionId: null,
      isHidden: false,
      account: { status: { not: "excluded" } },
    },
    include: {
      category: true,
      account: true,
      emailRefs: { select: { subject: true } },
    },
  });
  const proposals = spendingMatches(rows);
  if (proposals.size === 0) return 0;
  const held = await lockTransactions(db, [...proposals.keys()]);
  const changes = [];
  const categories = new Map<string, string>();
  for (const row of rows) {
    const name = proposals.get(row.id);
    const current = held.get(row.id);
    if (
      name === undefined ||
      current === undefined ||
      current.updatedAt.getTime() !== row.updatedAt.getTime()
    )
      continue;
    const target = categories.get(name) ?? (await resolveCategoryId(db, name));
    categories.set(name, target);
    const { id, categoryId, reviewedBy, reviewedAt, isTransfer, needsReview } =
      row;
    changes.push({
      id,
      categoryId,
      reviewedBy,
      reviewedAt: reviewedAt?.toISOString() ?? null,
      isTransfer,
      needsReview,
      target,
    });
    await db.transaction.update({
      where: { id },
      data: {
        categoryId: target,
        isTransfer: false,
        needsReview: false,
        reviewedAt: now,
        reviewedBy: AUTO_REVIEWER,
      },
    });
  }
  if (changes.length > 0)
    await db.auditEvent.create({
      data: {
        ...batch,
        action: "spending.apply",
        actor: AUTO_REVIEWER,
        after: { at: now.toISOString(), changes },
      },
    });
  return changes.length;
}

function stillCorrected(
  row: PrismaTransactionWithRelations,
  target: string,
  at: string,
) {
  return (
    row.reviewedAt?.toISOString() === at &&
    row.reviewedBy === AUTO_REVIEWER &&
    row.categoryId === target &&
    row.flaggedAt === null &&
    !row.isHidden &&
    !row.pending &&
    !row.isSplitParent &&
    row.flowOverride === null &&
    !row.needsReview &&
    !row.isTransfer
  );
}

export function createCorrections(db: FinancePrismaClient, clock: () => Date) {
  return {
    apply: () => db.$transaction((tx) => apply(tx, clock()), BATCH_TRANSACTION),
    async latest() {
      const last = await latest(db);
      return last === null
        ? null
        : { id: last.id, count: last.changes.length, at: last.at };
    },
    undo: (id: string) =>
      db.$transaction(async (tx) => {
        const last = await latest(tx);
        if (last?.id !== id)
          throw new TRPCError({
            code: "CONFLICT",
            message: "The latest corrections changed. Refresh and try again.",
          });
        const held = await lockTransactions(
          tx,
          last.changes.map((row) => row.id),
        );
        let count = 0;
        for (const { target, reviewedAt, ...before } of last.changes) {
          const row = held.get(before.id);
          if (row === undefined || !stillCorrected(row, target, last.at))
            continue;
          await tx.transaction.update({
            where: { id: row.id },
            data: {
              categoryId: before.categoryId,
              isTransfer: before.isTransfer,
              needsReview: before.needsReview,
              reviewedBy: before.reviewedBy,
              reviewedAt: reviewedAt === null ? null : new Date(reviewedAt),
              externalRefs: mergeRefs(row.externalRefs, { keepCategory: true }),
            },
          });
          count++;
        }
        await tx.auditEvent.create({
          data: {
            ...batch,
            action: "spending.undo",
            actor: "workbench",
            after: { id, count },
          },
        });
        return count;
      }, BATCH_TRANSACTION),
  };
}
