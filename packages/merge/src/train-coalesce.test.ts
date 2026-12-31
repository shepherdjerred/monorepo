import { Temporal } from "@js-temporal/polyfill";
import type { MergeStatus } from "@shepherdjerred/ops-model/merge.ts";
import {
  DEFAULT_MERGE_TRAIN_CONFIG,
  type MergeTrainConfig,
} from "@shepherdjerred/ops-model/merge-train.ts";
import { describe, expect, test } from "vitest";
import {
  selectBatchesForTrain,
  shouldHoldCoalesce,
} from "./infrastructure/train-coalesce.ts";

const baseSha = "a".repeat(40);
const treeSha = "b".repeat(40);

function batch(
  index: number,
  prCount: number,
  overrides: Partial<MergeStatus> = {},
): MergeStatus {
  const now = Temporal.Now.instant().toString();
  return {
    id: `MB-${String(index)}`,
    attempt: 1,
    revision: 1,
    mode: prCount === 1 ? "single" : "atomic",
    members: Array.from({ length: prCount }, (_, offset) => ({
      pr: index * 100 + offset + 1,
      headSha: String((index + offset) % 10).repeat(40),
    })),
    prepared: null,
    githubRequestId: null,
    trainEligibleBaseSha: baseSha,
    state: "queued",
    needsAction: false,
    terminal: false,
    reason: null,
    commits: [],
    queuePosition: index,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function config(overrides: Partial<MergeTrainConfig> = {}): MergeTrainConfig {
  return {
    ...DEFAULT_MERGE_TRAIN_CONFIG,
    enabled: true,
    coalesceWindowSeconds: 60,
    maxBatchSize: 6,
    maxPrsPerTrain: 15,
    ...overrides,
  };
}

describe("selectBatchesForTrain", () => {
  test("accumulates FIFO batches up to maxPrsPerTrain without skipping oversized stacks", () => {
    const b1 = batch(1, 3);
    const b2 = batch(2, 2);
    const b3 = batch(3, 4);
    const b4 = batch(4, 1);

    const res = selectBatchesForTrain([b1, b2, b3, b4], 6);
    expect(res.selected.map((item) => item.id)).toEqual(["MB-1", "MB-2"]);
    expect(res.cappedByPrLimit).toBe(true);
  });

  test("keeps the first atomic stack even when larger than maxPrsPerTrain (up to 30 PRs)", () => {
    const big = batch(1, 20);
    const next = batch(2, 1);

    const res = selectBatchesForTrain([big, next], 10);
    expect(res.selected.map((item) => item.id)).toEqual(["MB-1"]);
    expect(res.cappedByPrLimit).toBe(true);
  });

  test("reports uncapped when all eligible batches fit within maxPrsPerTrain", () => {
    const res = selectBatchesForTrain([batch(1, 2), batch(2, 3)], 6);
    expect(res.selected.map((item) => item.id)).toEqual(["MB-1", "MB-2"]);
    expect(res.cappedByPrLimit).toBe(false);
  });
});

describe("shouldHoldCoalesce", () => {
  test("under trainFirst: forms a 1-PR train immediately with 0s delay when idle", () => {
    const readyBatch = batch(1, 1, {
      state: "ready",
      trainEligibleBaseSha: undefined,
      prepared: { baseSha, treeSha, stackNumber: null },
    });
    const staleBatch = batch(2, 1);

    expect(
      shouldHoldCoalesce([readyBatch], 1, config({ trainFirst: true })),
    ).toBe(false);
    expect(
      shouldHoldCoalesce([staleBatch], 1, config({ trainFirst: true })),
    ).toBe(false);
  });

  test("under trainFirst=false: preserves idle fast-path for single ready batch", () => {
    const readyBatch = batch(1, 1, {
      state: "ready",
      trainEligibleBaseSha: undefined,
      prepared: { baseSha, treeSha, stackNumber: null },
    });
    const staleBatch = batch(2, 1);

    expect(
      shouldHoldCoalesce([readyBatch], 1, config({ trainFirst: false })),
    ).toBe(true);
    expect(
      shouldHoldCoalesce([staleBatch], 1, config({ trainFirst: false })),
    ).toBe(false);
  });

  test("holds within coalesceWindowSeconds when another batch is waiting and train is not full", () => {
    expect(
      shouldHoldCoalesce([batch(1, 2)], 2, config({ trainFirst: true }), false),
    ).toBe(true);
  });

  test("does not wait coalesceWindowSeconds when PR cap is reached or next batch overflows", () => {
    const cfg = config({ trainFirst: true, maxPrsPerTrain: 5 });
    expect(shouldHoldCoalesce([batch(1, 3)], 2, cfg, true)).toBe(false);
    expect(shouldHoldCoalesce([batch(1, 3), batch(2, 2)], 3, cfg, false)).toBe(
      false,
    );
  });
});
