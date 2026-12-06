import { describe, expect, test } from "vitest";
import { temporalWorkRetired } from "./work-features.ts";

describe("Scout Temporal production policy", () => {
  test.each([
    ["progression-reconciliation", false],
    ["notification-intent-expiry", false],
    ["competition-refresh", false],
    ["clash-snapshot", false],
    ["prematch", false],
  ])("keeps current %s work active", (kind, expected) => {
    expect(temporalWorkRetired(kind)).toBe(expected);
  });
});

test.each([
  "bucks-reconciliation",
  "weekly-bucks-leaderboard",
  "mvp-tally-refresh",
])("retired %s completes without effects in every stage", (kind) => {
  expect(temporalWorkRetired(kind)).toBe(true);
});
