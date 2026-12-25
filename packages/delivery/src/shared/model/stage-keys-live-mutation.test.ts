import { describe, expect, test } from "vitest";
import { TofuRecipeSchema } from "./recipe-contract.ts";
import { mayHaveLiveMutation } from "./stage-keys.ts";

const tofu = TofuRecipeSchema.parse({
  kind: "tofu",
  stack: "discord",
  archiveComponent: "archive:tofu-discord",
  runner: { service: "ci", component: "image:ci-base" },
  steps: ["plan", "approve", "apply"].map((kind) => ({
    kind,
    instance: "stack:discord",
  })),
  sharedLock: "platform",
});
const running = (...keys: string[]) =>
  keys.map((key) => ({ key, status: "running" }));

describe("possibly-live mutation", () => {
  test("a tofu plan and an approval wait change nothing", () => {
    // INC-168 and INC-210: the plan succeeded and its approval never came.
    expect(
      mayHaveLiveMutation(tofu, [
        { key: "step-plan", status: "succeeded" },
        ...running("step-approve"),
      ]),
    ).toBe(false);
    expect(mayHaveLiveMutation(tofu, running("step-plan"))).toBe(false);
  });

  test("a gate changes nothing, at the top level or in a sub-recipe", () => {
    expect(
      mayHaveLiveMutation(
        tofu,
        running("step-players-offline", "sub2-step-stream-idle"),
      ),
    ).toBe(false);
  });

  test("an apply, a write and an unknown stage may be live", () => {
    for (const key of [
      "step-apply",
      "step-apply-safety",
      "step-sync",
      "reconcile",
      "step-something-new",
    ])
      expect(mayHaveLiveMutation(tofu, running("step-approve", key))).toBe(
        true,
      );
  });
});
