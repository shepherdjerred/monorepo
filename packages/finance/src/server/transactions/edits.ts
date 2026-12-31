/** What a person changes about transactions. Every edit is audited. */

import type { Prisma } from "#generated/prisma/client.ts";
import { absCents, sumCents } from "@shepherdjerred/finance/engine/money.ts";
import { resolveCategoryId } from "@shepherdjerred/finance/server/ledger/categories.ts";
import { refreshEstimatedBalance } from "@shepherdjerred/finance/server/ledger/estimates.ts";
import {
  centsToDollars,
  dollarsToCents,
} from "@shepherdjerred/finance/server/prisma-store-mappers.ts";
import { GUESS_REVIEWER } from "@shepherdjerred/finance/server/grooming/store.ts";
import {
  BATCH_TRANSACTION,
  type FinancePrismaClient,
  type FinancePrismaTx,
  type PrismaTransactionWithRelations,
  TX_INCLUDE,
} from "@shepherdjerred/finance/server/prisma-store-types.ts";
import type { TransactionSplit } from "@shepherdjerred/finance/server/types.ts";
import { TRPCError } from "@trpc/server";
import { isUsual, loadQueue } from "./suggestions.ts";
import { UndoLog } from "./undo-log.ts";

export type EditResult = {
  readonly ids: readonly string[];
  /** Pass to `undo`. Null when there was nothing to change. */
  readonly undoId: string | null;
};

export type TransactionEdits = {
  /** Keeps the category it has and takes it off the review list. */
  readonly approve: (id: string) => Promise<EditResult>;
  readonly setCategory: (input: {
    readonly id: string;
    readonly category: string;
  }) => Promise<EditResult>;
  /** Files those of the given rows that nothing is unusual about. */
  readonly acceptUsual: (ids: readonly string[]) => Promise<EditResult>;
  /** A hidden transaction counts nowhere until it is shown again. */
  readonly setHidden: (input: {
    readonly id: string;
    readonly hidden: boolean;
  }) => Promise<EditResult>;
  /** A flagged transaction waits in Review until a person settles it. */
  readonly setFlagged: (input: {
    readonly id: string;
    readonly flagged: boolean;
  }) => Promise<EditResult>;
  readonly saveSplits: (input: {
    readonly id: string;
    readonly splits: readonly TransactionSplit[];
  }) => Promise<void>;
  readonly undo: (undoId: string) => Promise<EditResult>;
};

const ACTOR = "workbench";
const BULK_REVIEWER = "workbench:bulk";
const NOTHING_CHANGED: EditResult = { ids: [], undoId: null };

async function requireRow(
  tx: FinancePrismaTx,
  id: string,
): Promise<PrismaTransactionWithRelations> {
  const row = await tx.transaction.findUnique({
    where: { id },
    include: TX_INCLUDE,
  });
  if (row === null) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Transaction not found",
    });
  }
  return row;
}

async function audit(
  tx: FinancePrismaTx,
  action: string,
  id: string,
  states: {
    readonly before?: Prisma.InputJsonObject;
    readonly after: Prisma.InputJsonObject;
  },
): Promise<void> {
  await tx.auditEvent.create({
    data: {
      actor: ACTOR,
      action: `transaction.${action}`,
      entityType: "transaction",
      entityId: id,
      ...states,
    },
  });
}

/** Only an existing category: a typo must not become a new one. */
async function requireCategory(tx: FinancePrismaTx, name: string) {
  const category = await tx.category.findUnique({ where: { name } });
  if (category === null) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `There is no category called ${name}`,
    });
  }
  return category;
}

async function fileRow(
  tx: FinancePrismaTx,
  row: PrismaTransactionWithRelations,
  choice: {
    readonly category: string;
    readonly now: Date;
    readonly reviewer: string;
  },
): Promise<void> {
  if (row.isSplitParent) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Each item has its own category; change the items instead",
    });
  }
  const category = await requireCategory(tx, choice.category);
  const isSame = category.id === row.categoryId;
  await tx.transaction.update({
    where: { id: row.id },
    data: {
      categoryId: category.id,
      // The newest decision by a person wins over what was set before it.
      ...(isSame
        ? {}
        : { isTransfer: category.type === "transfer", flowOverride: null }),
      needsReview: false,
      flaggedAt: null,
      reviewedAt: choice.now,
      reviewedBy: choice.reviewer,
    },
  });
  await audit(tx, "set_category", row.id, {
    before: {
      category: row.category?.name ?? null,
      needsReview: row.needsReview,
      isTransfer: row.isTransfer,
      flowOverride: row.flowOverride,
    },
    after: { category: category.name, needsReview: false },
  });
}

async function hideRow(
  tx: FinancePrismaTx,
  row: { readonly id: string; readonly accountId: string },
  hidden: boolean,
  now: Date,
): Promise<void> {
  await tx.transaction.update({
    where: { id: row.id },
    data: { isHidden: hidden },
  });
  // The items of a split purchase are what counts, so they follow it.
  await tx.transaction.updateMany({
    where: { parentTransactionId: row.id },
    data: { isHidden: hidden },
  });
  await refreshEstimatedBalance(tx, row.accountId, now);
}

async function replaceSplits(
  tx: FinancePrismaTx,
  row: PrismaTransactionWithRelations,
  splits: readonly TransactionSplit[],
): Promise<void> {
  const total = absCents(row.amountCents);
  const amounts = splits.map((split) => dollarsToCents(split.amount));
  const sum = sumCents(amounts);
  if (sum !== total) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Split sum ($${centsToDollars(sum).toFixed(2)}) must equal transaction total ($${centsToDollars(total).toFixed(2)})`,
    });
  }
  await tx.transaction.deleteMany({ where: { parentTransactionId: row.id } });
  const sign = row.amountCents < 0n ? -1n : 1n;
  for (const [index, split] of splits.entries()) {
    await tx.transaction.create({
      data: {
        accountId: row.accountId,
        categoryId: await resolveCategoryId(tx, split.category),
        parentTransactionId: row.id,
        date: row.date,
        amountCents: dollarsToCents(split.amount) * sign,
        merchantName: split.item,
        dedupHash: `${row.dedupHash}:split:${String(index)}`,
        externalRefs: { sku: split.sku, splitId: split.id },
      },
    });
  }
  await tx.transaction.update({
    where: { id: row.id },
    data: { isSplitParent: true },
  });
  await audit(tx, "save_splits", row.id, {
    after: { splitCount: splits.length },
  });
}

async function approveRow(
  tx: FinancePrismaTx,
  id: string,
  choice: { readonly now: Date; readonly reviewer: string },
): Promise<void> {
  await tx.transaction.update({
    where: { id },
    data: {
      needsReview: false,
      flaggedAt: null,
      reviewedAt: choice.now,
      reviewedBy: choice.reviewer,
    },
  });
  await audit(tx, "approve", id, {
    before: { needsReview: true },
    after: { needsReview: false },
  });
}

export function createTransactionEdits(
  prisma: FinancePrismaClient,
  clock: () => Date,
): TransactionEdits {
  const undoLog = new UndoLog();

  /** Runs an edit, then remembers how to take it back. */
  async function edit(
    id: string,
    change: (
      tx: FinancePrismaTx,
      row: PrismaTransactionWithRelations,
    ) => Promise<void>,
  ): Promise<EditResult> {
    const before = await prisma.$transaction(async (tx) => {
      const row = await requireRow(tx, id);
      await change(tx, row);
      return row;
    });
    return { ids: [id], undoId: undoLog.record([before]) };
  }

  return {
    async approve(id) {
      const row = await requireRow(prisma, id);
      if (!row.needsReview) return NOTHING_CHANGED;
      return edit(id, (tx) =>
        approveRow(tx, id, { now: clock(), reviewer: ACTOR }),
      );
    },

    setCategory: ({ id, category }) =>
      edit(id, (tx, row) =>
        fileRow(tx, row, { category, now: clock(), reviewer: ACTOR }),
      ),

    async acceptUsual(ids) {
      const wanted = new Set(ids);
      const queue = await loadQueue(prisma);
      // Judged again here: something since the page loaded may stand out.
      const usual = queue.filter(
        (entry) => wanted.has(entry.row.id) && isUsual(entry),
      );
      if (usual.length === 0) return NOTHING_CHANGED;
      await prisma.$transaction(async (tx) => {
        for (const { row, suggestion } of usual) {
          const now = clock();
          await (suggestion === null || row.isSplitParent
            ? approveRow(tx, row.id, { now, reviewer: BULK_REVIEWER })
            : fileRow(tx, row, {
                category: suggestion.category,
                now,
                reviewer: suggestion.isMatch ? BULK_REVIEWER : GUESS_REVIEWER,
              }));
        }
      }, BATCH_TRANSACTION);
      return {
        ids: usual.map(({ row }) => row.id),
        undoId: undoLog.record(usual.map(({ row }) => row)),
      };
    },

    setHidden: ({ id, hidden }) =>
      edit(id, async (tx, row) => {
        await hideRow(tx, row, hidden, clock());
        await audit(tx, hidden ? "hide" : "unhide", id, {
          before: { isHidden: row.isHidden },
          after: { isHidden: hidden },
        });
      }),

    setFlagged: ({ id, flagged }) =>
      edit(id, async (tx, row) => {
        await tx.transaction.update({
          where: { id },
          data: flagged
            ? {
                needsReview: true,
                flaggedAt: clock(),
                reviewedAt: null,
                reviewedBy: null,
              }
            : { flaggedAt: null },
        });
        await audit(tx, flagged ? "flag" : "unflag", id, {
          before: {
            flagged: row.flaggedAt !== null,
            needsReview: row.needsReview,
          },
          after: { flagged },
        });
      }),

    async saveSplits({ id, splits }) {
      await prisma.$transaction(async (tx) => {
        await replaceSplits(tx, await requireRow(tx, id), splits);
      });
    },

    async undo(undoId) {
      const entry = undoLog.lookup(undoId);
      await prisma.$transaction(async (tx) => {
        for (const { id, isHidden, ...state } of entry.rows) {
          const row = await requireRow(tx, id);
          await tx.transaction.update({ where: { id }, data: state });
          if (row.isHidden !== isHidden) {
            await hideRow(tx, row, isHidden, clock());
          }
          await audit(tx, "undo", id, {
            after: {
              categoryId: state.categoryId,
              needsReview: state.needsReview,
              isHidden,
            },
          });
        }
      }, BATCH_TRANSACTION);
      undoLog.forget(undoId);
      return { ids: entry.rows.map((row) => row.id), undoId: null };
    },
  };
}
