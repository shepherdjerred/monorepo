import { expect, it } from "vitest";
import {
  PromotionExecutionHealthSchema,
  promotionExecutionStopped,
  promotionRetryAt,
  recordPromotionExecutionOutcome,
} from "./execution-health.ts";

it("keeps legacy counts without inferring failure days and resets calendar gaps", () => {
  let state = PromotionExecutionHealthSchema.parse({
    consecutiveFailures: 8,
    lastOccurrenceId: "legacy",
  });
  expect(promotionExecutionStopped(state)).toBe(false);
  expect(promotionRetryAt(state)).toBe(0);
  for (const [index, at] of [
    "2026-10-31T23:00:00Z",
    "2026-11-01T23:00:00Z",
    "2026-11-03T23:00:00Z",
  ].entries()) {
    state = recordPromotionExecutionOutcome(state, {
      occurrenceId: String(index),
      outcome: "failure",
      at,
    });
  }
  expect(state.consecutiveFailures).toBe(11);
  expect(state.failedDays).toEqual(["2026-11-03"]);
  expect(promotionExecutionStopped(state)).toBe(false);
  expect(promotionRetryAt(state)).toBe(Date.parse("2026-11-04T03:00:00Z"));
  const reset = recordPromotionExecutionOutcome(state, {
    occurrenceId: "success",
    outcome: "success",
    at: "2026-11-04T23:00:00Z",
  });
  expect(reset.consecutiveFailures).toBe(0);
  expect(reset.failedDays).toBeUndefined();
  expect(promotionRetryAt(reset)).toBe(0);
});
