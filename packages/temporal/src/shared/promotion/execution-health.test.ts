import { expect, it } from "vitest";
import {
  initialPromotionExecutionHealth,
  PromotionExecutionHealthSchema,
  promotionFailureSustained,
  promotionRetryAt,
  recordPromotionExecutionOutcome,
} from "./execution-health.ts";

it("retries daily after failures on three consecutive Pacific days and recovers on success", () => {
  let state = initialPromotionExecutionHealth;
  for (const [index, at] of [
    "2026-12-01T19:00:00Z",
    "2026-12-02T01:00:00Z",
    "2026-12-02T04:00:00Z",
    "2026-12-02T19:00:00Z",
  ].entries()) {
    state = recordPromotionExecutionOutcome(state, {
      occurrenceId: String(index),
      outcome: "failure",
      at,
    });
    expect(promotionFailureSustained(state)).toBe(false);
  }
  state = recordPromotionExecutionOutcome(state, {
    occurrenceId: "next-day",
    outcome: "failure",
    at: "2026-12-03T19:00:00Z",
  });
  expect(state.failedDays).toEqual(["2026-12-01", "2026-12-02", "2026-12-03"]);
  expect(promotionFailureSustained(state)).toBe(true);
  // The next day's sweep at the same hour is due, and none before it.
  expect(promotionRetryAt(state)).toBeGreaterThan(
    Date.parse("2026-12-04T04:00:00Z"),
  );
  expect(promotionRetryAt(state)).toBeLessThan(
    Date.parse("2026-12-04T19:00:00Z"),
  );
  const recovered = recordPromotionExecutionOutcome(state, {
    occurrenceId: "recovered",
    outcome: "success",
    at: "2026-12-04T19:00:00Z",
  });
  expect(promotionFailureSustained(recovered)).toBe(false);
  expect(promotionRetryAt(recovered)).toBe(0);
});

it("keeps legacy counts without inferring failure days and resets calendar gaps", () => {
  let state = PromotionExecutionHealthSchema.parse({
    consecutiveFailures: 8,
    lastOccurrenceId: "legacy",
  });
  expect(promotionFailureSustained(state)).toBe(false);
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
  expect(promotionFailureSustained(state)).toBe(false);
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
