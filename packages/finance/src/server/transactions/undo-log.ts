/** Puts transactions back exactly as they were before an edit. */

import type { Transaction as PrismaTransaction } from "#generated/prisma/client.ts";
import { TRPCError } from "@trpc/server";

export type RowState = Pick<
  PrismaTransaction,
  | "id"
  | "categoryId"
  | "isTransfer"
  | "flowOverride"
  | "needsReview"
  | "reviewedAt"
  | "reviewedBy"
  | "flaggedAt"
  | "isHidden"
>;

export type UndoEntry = {
  readonly id: string;
  readonly rows: readonly {
    readonly before: RowState;
    /** What the edit left. Anything else is a newer change. */
    readonly after: RowState;
  }[];
};

const MAX_ENTRIES = 100;

function stateOf(row: RowState): RowState {
  return {
    id: row.id,
    categoryId: row.categoryId,
    isTransfer: row.isTransfer,
    flowOverride: row.flowOverride,
    needsReview: row.needsReview,
    reviewedAt: row.reviewedAt,
    reviewedBy: row.reviewedBy,
    flaggedAt: row.flaggedAt,
    isHidden: row.isHidden,
  };
}

/** Whether nobody, a sync included, has decided anything else since. */
export function isSameState(a: RowState, b: RowState): boolean {
  return Bun.deepEquals(stateOf(a), stateOf(b));
}

/** Kept in memory: undo is for the last few minutes, not for history. */
export class UndoLog {
  private readonly entries: UndoEntry[] = [];

  record(rows: UndoEntry["rows"]): string {
    const id = crypto.randomUUID();
    this.entries.push({
      id,
      rows: rows.map(({ before, after }) => ({
        before: stateOf(before),
        after: stateOf(after),
      })),
    });
    if (this.entries.length > MAX_ENTRIES) this.entries.shift();
    return id;
  }

  lookup(id: string): UndoEntry {
    const entry = this.entries.find((item) => item.id === id);
    if (entry === undefined) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message:
          "This change can no longer be undone here. Open the transaction to change it",
      });
    }
    return entry;
  }

  forget(id: string): void {
    const index = this.entries.findIndex((entry) => entry.id === id);
    if (index !== -1) this.entries.splice(index, 1);
  }
}
