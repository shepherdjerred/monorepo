import { promotionFailureNotice } from "#shared/promotion/attention.ts";
import { expect, it } from "vitest";
import {
  initialPromotionState,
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

it("keeps retrying a target that failed on three consecutive Pacific days", async () => {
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
  const failing = await readPromotionState(store, "pmc");
  expect(promotionFailureNotice(failing)).toContain("5 attempts");
  expect(failing.executionHealth.failedDays).toEqual([
    "2026-11-26",
    "2026-11-27",
    "2026-11-28",
  ]);
  expect(promotionRunBlocked(failing)).toBe(false);
  let executed = false;
  await executeLocalPromotion({
    store,
    target: promotionTarget("pmc"),
    mode: "run",
    execute: async () => {
      executed = true;
    },
  });
  expect(executed).toBe(true);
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

function filteredState(targetId: string, daysAgo: number) {
  const at = Date.now() - daysAgo * 86_400_000;
  const state = initialPromotionState(targetId, 900);
  state.nextEligibleAt = new Date(at + 7 * 86_400_000).toISOString();
  state.attempts.push({
    occurrenceId: "filtered",
    attemptedAt: new Date(at).toISOString(),
    settledAt: new Date(at + 60_000).toISOString(),
    status: "filtered",
    receiptUrl: "https://example.com/receipt/",
    evidenceKey: "fixture",
    contentHash: "fixture",
    beforeSubmission: [],
  });
  return state;
}

it.each([
  { targetId: "pmc", daysAgo: 30 },
  { targetId: "reddit-mcservers", daysAgo: 6 },
])(
  "holds a filtered $targetId after $daysAgo days until its exact removal is reviewed",
  ({ targetId, daysAgo }) => {
    const state = filteredState(targetId, daysAgo);
    expect(promotionRunBlocked(state)).toBe(true);
    expect(promotionRunBlocked(resumePromotionState(state, false))).toBe(true);
    const resumed = resumePromotionState(state, true);
    expect(promotionRunBlocked(resumed)).toBe(false);
    expect(resumed.nextEligibleAt).toBe(state.nextEligibleAt);
    expect(resumed.attempts).toEqual(state.attempts);
  },
);

it("lets a filtered Reddit community post again after its week of rest", () => {
  expect(promotionRunBlocked(filteredState("reddit-mcservers", 8))).toBe(false);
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
