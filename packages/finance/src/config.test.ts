import { VIRTUAL_KEYS_DESIRED_STATE } from "@shepherdjerred/llm-policy";
import { expect, it } from "vitest";
import {
  createBehaviorConfig,
  loadBootstrap,
  resolveClientRoot,
} from "./config.ts";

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

it("parses optional client root and internal token from bootstrap env", () => {
  const cfg = loadBootstrap({
    DATABASE_URL: "postgresql://user:pass@localhost:5432/finance",
    FINANCE_CLIENT_ROOT: "/usr/share/finance/client",
    FINANCE_INTERNAL_TOKEN: "secret-token",
  });
  expect(cfg.FINANCE_CLIENT_ROOT).toBe("/usr/share/finance/client");
  expect(cfg.FINANCE_INTERNAL_TOKEN).toBe("secret-token");
  expect(resolveClientRoot({ FINANCE_CLIENT_ROOT: "  /tmp/dist  " })).toBe(
    "/tmp/dist",
  );
  expect(resolveClientRoot({ FINANCE_CLIENT_ROOT: "   " })).toBeUndefined();
});
