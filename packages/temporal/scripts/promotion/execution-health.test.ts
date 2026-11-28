import { expect, it } from "vitest";
import {
  initialPromotionState,
  promotionFailurePause,
  promotionRunBlocked,
  resumePromotionState,
} from "#shared/promotion/model.ts";
import { memoryPromotionStore } from "#activities/promotion/test-support.ts";
import {
  readPromotionState,
  updatePromotionState,
} from "#activities/promotion/store.ts";
import { recordPromotionExecutionHealth } from "#activities/promotion/control/execution-health.ts";
import { executeLocalPromotion } from "./local-execution.ts";
import { promotionTarget } from "#activities/promotion/manifest.ts";

it("stops only for three consecutive failures spanning three consecutive Pacific days", async () => {
  const store = memoryPromotionStore();
  const record = (
    occurrenceId: string,
    outcome: "success" | "failure" | "skip",
    mode: "run" | "preview" | "reconcile" = "run",
    at = "2026-11-27T07:50:00Z",
  ) =>
    recordPromotionExecutionHealth({
      store,
      targetId: "pmc",
      occurrenceId,
      outcome,
      mode,
      at,
    });
  await record("one", "failure");
  expect(promotionRunBlocked(await readPromotionState(store, "pmc"))).toBe(
    false,
  );
  await record("one", "failure");
  await record("cooldown", "skip");
  await record("preview", "failure", "preview");
  await record("reconcile", "failure", "reconcile");
  const once = await readPromotionState(store, "pmc");
  expect(once.executionHealth.consecutiveFailures).toBe(1);
  await record("two", "failure");
  await record("three", "failure");
  const sameDay = await readPromotionState(store, "pmc");
  expect(sameDay.executionHealth.failedDays).toEqual(["2026-11-26"]);
  expect(promotionRunBlocked(sameDay)).toBe(false);
  await record("four", "failure", "run", "2026-11-27T08:10:00Z");
  expect(promotionRunBlocked(await readPromotionState(store, "pmc"))).toBe(
    false,
  );
  await record("five", "failure", "run", "2026-11-28T08:10:00Z");
  const paused = await readPromotionState(store, "pmc");
  expect(promotionFailurePause(paused)).toContain("5 consecutive failures");
  expect(paused.executionHealth.failedDays).toEqual([
    "2026-11-26",
    "2026-11-27",
    "2026-11-28",
  ]);
  expect(promotionRunBlocked(paused)).toBe(true);
  await expect(
    executeLocalPromotion({
      store,
      target: promotionTarget("pmc"),
      mode: "run",
      execute: async () => {
        throw new Error("Should not execute");
      },
    }),
  ).rejects.toThrow("3 consecutive Pacific days");
});

it("resets the consecutive streak on success and retains explicit pauses", async () => {
  const store = memoryPromotionStore();
  for (const [occurrenceId, outcome] of [
    ["one", "failure"],
    ["two", "success"],
    ["three", "failure"],
  ] as const)
    await recordPromotionExecutionHealth({
      store,
      targetId: "pmc",
      mode: "run",
      occurrenceId,
      outcome,
    });
  const once = await readPromotionState(store, "pmc");
  expect(once.executionHealth.consecutiveFailures).toBe(1);
  await updatePromotionState(store, "pmc", (s) => ({ ...s, paused: true }));
  await recordPromotionExecutionHealth({
    store,
    targetId: "pmc",
    mode: "reconcile",
    occurrenceId: "confirmed",
    outcome: "success",
  });
  const state = await readPromotionState(store, "pmc");
  expect(state.executionHealth.consecutiveFailures).toBe(0);
  expect(promotionRunBlocked(state)).toBe(true);
});

it("accepts a successful retry within the same occurrence without recounting its failed delivery", async () => {
  const store = memoryPromotionStore();
  const input = {
    store,
    targetId: "pmc",
    mode: "run" as const,
    occurrenceId: "same",
  };
  await recordPromotionExecutionHealth({ ...input, outcome: "failure" });
  await recordPromotionExecutionHealth({ ...input, outcome: "success" });
  await recordPromotionExecutionHealth({ ...input, outcome: "failure" });
  const state = await readPromotionState(store, "pmc");
  expect(state.executionHealth.consecutiveFailures).toBe(0);
});

it("retries an ordinary diagnostic but preserves ambiguous publication protection", async () => {
  const store = memoryPromotionStore();
  await updatePromotionState(store, "pmc", (s) => ({
    ...s,
    blockedReason: "Transient transport error",
  }));
  let calls = 0;
  await executeLocalPromotion({
    store,
    target: promotionTarget("pmc"),
    mode: "run",
    execute: async () => {
      calls++;
    },
  });
  expect(calls).toBe(1);
  const state = initialPromotionState("pmc", 900);
  state.attempts.push({
    occurrenceId: "uncertain",
    attemptedAt: new Date().toISOString(),
    settledAt: null,
    status: "uncertain",
    receiptUrl: null,
    evidenceKey: null,
    contentHash: "fixture",
    beforeSubmission: [],
  });
  expect(promotionRunBlocked(state)).toBe(true);
});

it("requires review of the exact filtered target without losing its cooldown or receipt", () => {
  const state = initialPromotionState("reddit-mcservers", 900);
  state.nextEligibleAt = "2026-12-04T00:00:00Z";
  state.attempts.push({
    occurrenceId: "filtered",
    attemptedAt: "2026-11-27T00:00:00Z",
    settledAt: "2026-11-27T00:01:00Z",
    status: "filtered",
    receiptUrl: "https://www.reddit.com/r/mcservers/comments/receipt/",
    evidenceKey: "fixture",
    contentHash: "fixture",
    beforeSubmission: [],
  });
  expect(promotionRunBlocked(state)).toBe(true);
  expect(promotionRunBlocked(resumePromotionState(state, false))).toBe(true);
  const resumed = resumePromotionState(state, true);
  expect(promotionRunBlocked(resumed)).toBe(false);
  expect(resumed.nextEligibleAt).toBe(state.nextEligibleAt);
  expect(resumed.attempts).toEqual(state.attempts);
});

it("ignores delayed duplicate outcomes after a new occurrence claims the source", async () => {
  const store = memoryPromotionStore();
  await updatePromotionState(store, "pmc", (state) => ({
    ...state,
    lastOccurrenceId: "new",
  }));
  for (const occurrenceId of ["old", "new", "old"]) {
    await recordPromotionExecutionHealth({
      store,
      targetId: "pmc",
      mode: "run",
      occurrenceId,
      outcome: "failure",
    });
  }
  const state = await readPromotionState(store, "pmc");
  expect(state.executionHealth.consecutiveFailures).toBe(1);
  expect(state.executionHealth.lastOccurrenceId).toBe("new");
});
