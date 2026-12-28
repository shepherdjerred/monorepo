import { describe, expect, test } from "vitest";
import type { ProposedChange } from "./classifier/types.ts";
import {
  ApplyIncompleteError,
  applyChanges,
  applyChangesAndThen,
  assertApplyComplete,
  type MonarchWriter,
} from "./apply.ts";
import path from "node:path";

type WriterCall =
  | { kind: "category"; transactionId: string; categoryId: string }
  | { kind: "flag"; transactionId: string }
  | {
      kind: "splits";
      transactionId: string;
      splits: Parameters<MonarchWriter["applySplits"]>[1];
    };

function makeChange(overrides: Partial<ProposedChange> = {}): ProposedChange {
  return {
    transactionId: "txn-1",
    transactionDate: "2026-04-01",
    merchantName: "Test Merchant",
    amount: -42.5,
    currentCategory: "Uncategorized",
    currentCategoryId: "cat-old",
    proposedCategory: "Groceries",
    proposedCategoryId: "cat-new",
    confidence: "high",
    type: "recategorize",
    ...overrides,
  };
}

function makeFakeWriter(failingTransactionId?: string, error?: Error) {
  const calls: WriterCall[] = [];
  const writer: MonarchWriter = {
    applyCategory: async (transactionId, categoryId) => {
      calls.push({ kind: "category", transactionId, categoryId });
      if (transactionId === failingTransactionId) {
        throw error ?? new Error(`Monarch write failed for ${transactionId}`);
      }
    },
    flagForReview: async (transactionId) => {
      calls.push({ kind: "flag", transactionId });
      if (transactionId === failingTransactionId) {
        throw error ?? new Error(`Monarch flag failed for ${transactionId}`);
      }
    },
    applySplits: async (transactionId, splits) => {
      calls.push({ kind: "splits", transactionId, splits });
      if (transactionId === failingTransactionId) {
        throw error ?? new Error(`Monarch split failed for ${transactionId}`);
      }
    },
  };
  return { calls, writer };
}

describe("applyChanges", () => {
  test("successful apply runs all writes, writes notes, and returns completed", async () => {
    const { calls, writer } = makeFakeWriter();
    const changes: ProposedChange[] = [
      makeChange({ transactionId: "txn-1" }),
      makeChange({
        transactionId: "txn-2",
        merchantName: "Flagged Merchant",
        type: "flag",
      }),
      makeChange({
        transactionId: "txn-3",
        merchantName: "Split Merchant",
        amount: -30,
        type: "split",
        splits: [
          {
            itemName: "Part A",
            amount: 10,
            categoryId: "cat-a",
            categoryName: "Cat A",
          },
          {
            itemName: "Part B",
            amount: 20,
            categoryId: "cat-b",
            categoryName: "Cat B",
            date: "2026-04-02",
          },
        ],
      }),
    ];

    let notesWritten = false;
    const report = await applyChangesAndThen(
      changes,
      false,
      async () => {
        notesWritten = true;
      },
      writer,
    );

    expect(report.outcome).toBe("completed");
    expect(report.applied).toEqual(changes);
    expect(report.failed).toEqual([]);
    expect(notesWritten).toBe(true);
    expect(calls).toEqual([
      { kind: "category", transactionId: "txn-1", categoryId: "cat-new" },
      { kind: "flag", transactionId: "txn-2" },
      {
        kind: "splits",
        transactionId: "txn-3",
        splits: [
          { amount: -10, categoryId: "cat-a", merchantName: "Part A" },
          {
            amount: -20,
            categoryId: "cat-b",
            merchantName: "Part B",
            date: "2026-04-02",
          },
        ],
      },
    ]);
  });

  test("failed middle write returns failed status, still attempts remaining writes, preserves cause, and skips notes", async () => {
    const rootCause = new Error(
      'HTTP 500: internal error {"response":{"errors":[]}}',
    );
    const { calls, writer } = makeFakeWriter("txn-2", rootCause);
    const first = makeChange({ transactionId: "txn-1", merchantName: "First" });
    const middle = makeChange({
      transactionId: "txn-2",
      merchantName: "Middle",
    });
    const third = makeChange({ transactionId: "txn-3", merchantName: "Third" });

    const report = await applyChanges([first, middle, third], false, writer);

    expect(report.outcome).toBe("failed");
    expect(report.applied).toEqual([first, third]);
    expect(report.failed).toEqual([{ change: middle, cause: rootCause }]);
    expect(calls.map((c) => c.transactionId)).toEqual([
      "txn-1",
      "txn-2",
      "txn-3",
    ]);

    expect(() => assertApplyComplete(report)).toThrow(ApplyIncompleteError);
    try {
      assertApplyComplete(report);
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(ApplyIncompleteError);
      if (error instanceof ApplyIncompleteError) {
        expect(error.failed).toEqual([{ change: middle, cause: rootCause }]);
        expect(error.message).toContain("Middle (txn-2)");
        expect(error.message).toContain("HTTP 500: internal error");
        expect(error.message).not.toContain('{"response":');
      }
    }

    let notesWritten = false;
    await expect(
      applyChangesAndThen(
        [first, middle, third],
        false,
        async () => {
          notesWritten = true;
        },
        writer,
      ),
    ).rejects.toThrow(ApplyIncompleteError);
    expect(notesWritten).toBe(false);
  });

  test("split change with missing or empty splits lands in failed without calling writer", async () => {
    const { calls, writer } = makeFakeWriter();
    const missingSplits = makeChange({
      transactionId: "txn-split-missing",
      merchantName: "Broken Split",
      type: "split",
      splits: undefined,
    });
    const emptySplits = makeChange({
      transactionId: "txn-split-empty",
      merchantName: "Empty Split",
      type: "split",
      splits: [],
    });

    const report = await applyChanges(
      [missingSplits, emptySplits],
      false,
      writer,
    );

    expect(report.outcome).toBe("failed");
    expect(report.applied).toEqual([]);
    expect(report.failed).toHaveLength(2);
    expect(report.failed[0]?.change).toBe(missingSplits);
    const firstCause = report.failed[0]?.cause;
    expect(firstCause).toBeInstanceOf(Error);
    if (firstCause instanceof Error) {
      expect(firstCause.message).toContain(
        "split change for txn-split-missing has no splits",
      );
    }
    expect(report.failed[1]?.change).toBe(emptySplits);
    expect(calls).toEqual([]);
    expect(() => assertApplyComplete(report)).toThrow(ApplyIncompleteError);
  });

  test("recategorizing to the same category is a no-op and counts as applied", async () => {
    const { calls, writer } = makeFakeWriter();
    const unchanged = makeChange({
      transactionId: "txn-same",
      currentCategory: "Groceries",
      currentCategoryId: "cat-groceries",
      proposedCategory: "Groceries",
      proposedCategoryId: "cat-groceries",
    });

    const report = await applyChanges([unchanged], false, writer);

    expect(report.outcome).toBe("completed");
    expect(report.applied).toEqual([unchanged]);
    expect(report.failed).toEqual([]);
    expect(calls).toEqual([]);
    expect(() => assertApplyComplete(report)).not.toThrow();
  });
});

describe("applyChanges CLI exit behavior", () => {
  test("CLI exits non-zero and does not write notes when an apply write fails", async () => {
    const applyModulePath = path.resolve(import.meta.dirname, "./apply.ts");
    const script = `
      import { applyChangesAndThen } from ${JSON.stringify(applyModulePath)};
      const writer = {
        applyCategory: async () => { throw new Error("Simulated Monarch write failure"); },
        flagForReview: async () => {},
        applySplits: async () => {},
      };
      const change = {
        transactionId: "txn-cli-fail",
        transactionDate: "2026-04-01",
        merchantName: "CLI Failure Merchant",
        amount: -19.99,
        currentCategory: "Uncategorized",
        currentCategoryId: "cat-old",
        proposedCategory: "Shopping",
        proposedCategoryId: "cat-new",
        confidence: "high",
        type: "recategorize",
      };
      try {
        await applyChangesAndThen([change], false, async () => {
          console.log("NOTES_WRITTEN");
        }, writer);
      } catch (error) {
        console.error("Fatal error:", error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    `;

    const result = Bun.spawnSync(["bun", "-e", script], {
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });

    expect(result.exitCode).toBe(1);
    expect(result.stdout.toString()).not.toContain("NOTES_WRITTEN");
    expect(result.stderr.toString()).toContain(
      "Simulated Monarch write failure",
    );
  });
});
