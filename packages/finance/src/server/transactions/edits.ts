/** What a person changes about transactions. Every edit is audited. */

import { AUTO_REVIEWER } from "@shepherdjerred/finance/server/grooming/apply.ts";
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
} from "@shepherdjerred/finance/server/prisma-store-types.ts";
import {
  lockTransactions,
  lockTransactionsAndAccounts,
} from "@shepherdjerred/finance/server/row-lock.ts";
import type { TransactionSplit } from "@shepherdjerred/finance/server/types.ts";
import { TRPCError } from "@trpc/server";
import { isUsual, loadQueue } from "./suggestions.ts";
import { isSameState, UndoLog } from "./undo-log.ts";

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
  readonly acceptUsual: (
    ids: readonly string[],
    automatic?: boolean,
  ) => Promise<EditResult>;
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
  /** Leaves alone, and out of `ids`, whatever has changed again since. */
  readonly undo: (undoId: string) => Promise<EditResult>;
};

const ACTOR = "workbench";
const BULK_REVIEWER = "workbench:bulk";
const NOTHING_CHANGED: EditResult = { ids: [], undoId: null };

/** Locked, so the row stays as it was read until the edit is saved. */
async function requireRow(
  tx: FinancePrismaTx,
  id: string,
  lock = lockTransactions,
): Promise<PrismaTransactionWithRelations> {
  const rows = await lock(tx, [id]);
  const row = rows.get(id);
  if (row === undefined) {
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

/** The items of a split purchase are what counts, so they follow it. */
async function hideItems(
  tx: FinancePrismaTx,
  parentTransactionId: string,
  isHidden: boolean,
): Promise<void> {
  await tx.transaction.updateMany({
    where: { parentTransactionId },
    data: { isHidden },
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
  await hideItems(tx, row.id, hidden);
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
  // New items start out visible, whatever the purchase is.
  if (row.isHidden) await hideItems(tx, row.id, true);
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

  /** Runs an edit of locked rows, then remembers how to take it back. */
  async function edit(
    change: (
      tx: FinancePrismaTx,
    ) => Promise<readonly PrismaTransactionWithRelations[]>,
  ): Promise<EditResult> {
    const changes = await prisma.$transaction(async (tx) => {
      const before = await change(tx);
      const after = await lockTransactions(
        tx,
        before.map((row) => row.id),
      );
      return before.flatMap((row) => {
        const left = after.get(row.id);
        return left === undefined ? [] : [{ before: row, after: left }];
      });
    }, BATCH_TRANSACTION);
    if (changes.length === 0) return NOTHING_CHANGED;
    return {
      ids: changes.map(({ before }) => before.id),
      undoId: undoLog.record(changes),
    };
  }

  function editRow(
    id: string,
    change: (
      tx: FinancePrismaTx,
      row: PrismaTransactionWithRelations,
    ) => Promise<void>,
    lock = lockTransactions,
  ): Promise<EditResult> {
    return edit(async (tx) => {
      const row = await requireRow(tx, id, lock);
      await change(tx, row);
      return [row];
    });
  }

  return {
    approve: (id) =>
      edit(async (tx) => {
        const row = await requireRow(tx, id);
        if (!row.needsReview) return [];
        await approveRow(tx, id, { now: clock(), reviewer: ACTOR });
        return [row];
      }),

    setCategory: ({ id, category }) =>
      editRow(id, (tx, row) =>
        fileRow(tx, row, { category, now: clock(), reviewer: ACTOR }),
      ),

    acceptUsual: (ids, automatic = false) =>
      edit(async (tx) => {
        const held = await lockTransactions(tx, ids);
        // Judged again, and only now that nobody else can change them.
        const queue = await loadQueue(tx);
        const usual = queue.filter(
          (entry) =>
            held.has(entry.row.id) &&
            isUsual(entry) &&
            (!automatic ||
              (!entry.row.pending && entry.suggestion?.isMatch === true)),
        );
        for (const { row, suggestion } of usual) {
          const now = clock();
          await (suggestion === null || row.isSplitParent
            ? approveRow(tx, row.id, { now, reviewer: BULK_REVIEWER })
            : fileRow(tx, row, {
                category: suggestion.category,
                now,
                reviewer: automatic
                  ? AUTO_REVIEWER
                  : suggestion.isMatch
                    ? BULK_REVIEWER
                    : GUESS_REVIEWER,
              }));
        }
        return usual.map(({ row }) => row);
      }),

    setHidden: ({ id, hidden }) =>
      editRow(
        id,
        async (tx, row) => {
          await hideRow(tx, row, hidden, clock());
          await audit(tx, hidden ? "hide" : "unhide", id, {
            before: { isHidden: row.isHidden },
            after: { isHidden: hidden },
          });
          // Hiding a purchase changes an estimated balance.
        },
        lockTransactionsAndAccounts,
      ),

    setFlagged: ({ id, flagged }) =>
      editRow(id, async (tx, row) => {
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
      }, BATCH_TRANSACTION);
    },

    async undo(undoId) {
      const entry = undoLog.lookup(undoId);
      const ids = await prisma.$transaction(async (tx) => {
        const rows = await lockTransactionsAndAccounts(
          tx,
          entry.rows.map(({ before }) => before.id),
        );
        const undone: string[] = [];
        for (const { before, after } of entry.rows) {
          const { id, isHidden, ...state } = before;
          const row = rows.get(id);
          if (row === undefined || !isSameState(row, after)) continue;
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
          undone.push(id);
        }
        return undone;
      }, BATCH_TRANSACTION);
      if (ids.length === 0) {
        throw new TRPCError({
          code: "CONFLICT",
          message:
            "There is a newer change to this transaction. Open it to change it",
        });
      }
      undoLog.forget(undoId);
      return { ids, undoId: null };
    },
  };
}
