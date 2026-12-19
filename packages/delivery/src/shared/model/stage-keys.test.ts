import { describe, expect, test } from "vitest";
import { isExternalConditionStageKey } from "./stage-keys.ts";

describe("isExternalConditionStageKey", () => {
  test.each([
    "step-players-offline",
    "step-stream-idle",
    "sub2-step-players-offline",
    "sub10-step-stream-idle",
  ])("%s is an external-condition gate's stage", (key) => {
    expect(isExternalConditionStageKey(key)).toBe(true);
  });

  test.each([
    "step-sync",
    "step-approve",
    "sub1-step-apply-safety",
    "test-step-players-offline",
    "sub2-test-step-players-offline",
    "sub0-step-players-offline",
    "subx-step-stream-idle",
    "step-players-offline-extra",
  ])("%s is not", (key) => {
    expect(isExternalConditionStageKey(key)).toBe(false);
  });
});
