import { expect, test } from "vitest";
import { exploreTurnSettings } from "#src/explore/runs/turn-model.ts";

test("the solo allowance only pays for the small model, whatever was asked", () => {
  expect(
    exploreTurnSettings({ pool: "solo", model: "gpt-6.1-sol", coach: null })
      .model,
  ).toBe("gpt-6-luna");
  expect(
    exploreTurnSettings({ pool: "server", model: "gpt-6.1-sol", coach: null })
      .model,
  ).toBe("gpt-6.1-sol");
});
