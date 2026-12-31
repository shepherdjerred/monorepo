import type { EditResult } from "@shepherdjerred/finance/server/transactions/edits.ts";
import { describe, expect, it } from "vitest";
import { acceptInParts, ROWS_AT_ONCE, undoParts } from "./edit-parts.ts";

const IDS = Array.from({ length: 2 * ROWS_AT_ONCE + 1 }, (_, index) =>
  String(index),
);

function server(failsAt?: number) {
  const sizes: number[] = [];
  const accept = (ids: string[]): Promise<EditResult> => {
    sizes.push(ids.length);
    return sizes.length === failsAt
      ? Promise.reject(new Error("Offline"))
      : Promise.resolve({ ids, undoId: `undo-${String(sizes.length)}` });
  };
  return { sizes, accept };
}

describe("accepting a long list", () => {
  it("sends all of it in parts, each with its own undo", async () => {
    const { sizes, accept } = server();
    expect(await acceptInParts(IDS, accept)).toEqual({
      ids: IDS,
      undoIds: ["undo-1", "undo-2", "undo-3"],
      problem: null,
    });
    expect(sizes).toEqual([ROWS_AT_ONCE, ROWS_AT_ONCE, 1]);
  });

  it("keeps what worked, and its undo, when a later part fails", async () => {
    const { sizes, accept } = server(2);
    expect(await acceptInParts(IDS, accept)).toEqual({
      ids: IDS.slice(0, ROWS_AT_ONCE),
      undoIds: ["undo-1"],
      problem: new Error("Offline"),
    });
    expect(sizes).toHaveLength(2);
  });

  it("fails when nothing worked", async () => {
    const { accept } = server(1);
    await expect(acceptInParts(IDS, accept)).rejects.toThrow("Offline");
  });
});

function undo(undoId: string): Promise<EditResult> {
  return undoId === "gone"
    ? Promise.reject(new Error("Newer change"))
    : Promise.resolve({ ids: [undoId], undoId: null });
}

describe("undoing it", () => {
  it("takes back every part, newest first, past one that cannot be", async () => {
    expect(await undoParts(["a", "gone", "b"], undo)).toEqual({
      ids: ["b", "a"],
      undoIds: [],
      problem: new Error("Newer change"),
    });
  });

  it("fails when no part could be", async () => {
    await expect(undoParts(["gone"], undo)).rejects.toThrow("Newer change");
  });
});
