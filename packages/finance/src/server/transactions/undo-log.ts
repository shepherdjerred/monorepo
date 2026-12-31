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
  readonly rows: readonly RowState[];
};

const MAX_ENTRIES = 100;

/** Kept in memory: undo is for the last few minutes, not for history. */
export class UndoLog {
  private readonly entries: UndoEntry[] = [];

  record(rows: readonly RowState[]): string {
    const id = crypto.randomUUID();
    this.entries.push({
      id,
      rows: rows.map((row) => ({
        id: row.id,
        categoryId: row.categoryId,
        isTransfer: row.isTransfer,
        flowOverride: row.flowOverride,
        needsReview: row.needsReview,
        reviewedAt: row.reviewedAt,
        reviewedBy: row.reviewedBy,
        flaggedAt: row.flaggedAt,
        isHidden: row.isHidden,
      })),
    });
    if (this.entries.length > MAX_ENTRIES) this.entries.shift();
    return id;
  }

  /** Finds an edit that can still be undone without losing a later one. */
  lookup(id: string): UndoEntry {
    const index = this.entries.findIndex((entry) => entry.id === id);
    const entry = this.entries[index];
    if (entry === undefined) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message:
          "This change can no longer be undone here. Open the transaction to change it",
      });
    }
    const touched = new Set(entry.rows.map((row) => row.id));
    const isBuried = this.entries
      .slice(index + 1)
      .some((later) => later.rows.some((row) => touched.has(row.id)));
    if (isBuried) {
      throw new TRPCError({
        code: "CONFLICT",
        message: "Undo the newer change to this transaction first",
      });
    }
    return entry;
  }

  forget(id: string): void {
    const index = this.entries.findIndex((entry) => entry.id === id);
    if (index !== -1) this.entries.splice(index, 1);
  }
}
