import { expect, test } from "vitest";
import { needsTrackerReview } from "@shepherdjerred/ops-model/support/tracker-lifecycle.ts";

test.each(["completed", "canceled"] as const)(
  "keeps a %s issue in review for each case without a later recorded reply",
  (kind) => {
    const closedAt = "2026-12-30T18:00:00.000Z";
    const terminal = { kind, closedAt };
    expect(needsTrackerReview(null, null)).toBe(false);
    expect(needsTrackerReview(terminal, null)).toBe(true);
    expect(
      needsTrackerReview(terminal, {
        createdAt: "2026-12-30T17:59:59.000Z",
        delivery: "delivered",
      }),
    ).toBe(true);
    const createdAt = "2026-12-30T18:00:01.000Z";
    expect(
      needsTrackerReview(terminal, { createdAt, delivery: "delivered" }),
    ).toBe(false);
    expect(needsTrackerReview(terminal, { createdAt, delivery: null })).toBe(
      false,
    );
    expect(
      needsTrackerReview(terminal, { createdAt, delivery: "unknown" }),
    ).toBe(true);
    expect(
      needsTrackerReview(terminal, { createdAt, delivery: "failed" }),
    ).toBe(true);
  },
);
