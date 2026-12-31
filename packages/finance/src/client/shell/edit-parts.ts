/** Sends a long list of edits in parts, and takes all the parts back. */

import type { EditResult } from "@shepherdjerred/finance/server/transactions/edits.ts";

/** Well under what the server takes at once. */
export const ROWS_AT_ONCE = 500;

export type PartsResult = {
  readonly ids: readonly string[];
  readonly undoIds: readonly string[];
  /** Why some of it did not work, when the rest did. */
  readonly problem: Error | null;
};

function asError(error: unknown): Error {
  return error instanceof Error
    ? error
    : new Error("It did not work.", { cause: error });
}

/** Stops at the first part that fails; what worked before it stays. */
export async function acceptInParts(
  ids: readonly string[],
  accept: (ids: string[]) => Promise<EditResult>,
): Promise<PartsResult> {
  const done: EditResult[] = [];
  let problem: Error | null = null;
  for (let at = 0; problem === null && at < ids.length; at += ROWS_AT_ONCE) {
    try {
      done.push(await accept(ids.slice(at, at + ROWS_AT_ONCE)));
    } catch (error) {
      if (done.length === 0) throw error;
      problem = asError(error);
    }
  }
  return {
    ids: done.flatMap((part) => part.ids),
    undoIds: done.flatMap(({ undoId }) => (undoId === null ? [] : [undoId])),
    problem,
  };
}

/** Newest first. One part that cannot be undone does not keep the others. */
export async function undoParts(
  undoIds: readonly string[],
  undo: (undoId: string) => Promise<EditResult>,
): Promise<PartsResult> {
  const ids: string[] = [];
  let problem: Error | null = null;
  for (const undoId of undoIds.toReversed()) {
    try {
      const undone = await undo(undoId);
      ids.push(...undone.ids);
    } catch (error) {
      problem = asError(error);
    }
  }
  if (problem !== null && ids.length === 0) throw problem;
  return { ids, undoIds: [], problem };
}
