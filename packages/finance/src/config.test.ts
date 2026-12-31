import { VIRTUAL_KEYS_DESIRED_STATE } from "@shepherdjerred/llm-policy";
import { expect, it } from "vitest";
import { createBehaviorConfig, loadBootstrap } from "./config.ts";

it("keeps one categorization run below the gateway key's daily budget", async () => {
  const limits = await createBehaviorConfig().value("llmCategorizerLimits");
  const key = VIRTUAL_KEYS_DESIRED_STATE.keys.find(
    ({ name }) => name === "finance",
  );
  expect(limits.maxCostUsdPerRun).toBeLessThan(
    key?.budgets.daily?.hardUsd ?? 0,
  );
});

it("does not start without a database", () => {
  expect(() => loadBootstrap({})).toThrow("DATABASE_URL");
  expect(() => loadBootstrap({ DATABASE_URL: "" })).toThrow("DATABASE_URL");
});
