import { expect, test, vi } from "vitest";
import { resolveFleetModel } from "@shepherdjerred/pr-fleet-controller/src/domain/model-resolution.ts";

const GATEWAY = {
  gateway: { url: "https://llm-gateway.example.test", apiKey: "test-key" },
};

test("fails before reconciliation without a gateway, even with a direct key", () => {
  vi.stubEnv("LLM_GATEWAY_URL", undefined);
  vi.stubEnv("LLM_GATEWAY_API_KEY", undefined);
  vi.stubEnv("OPENAI_API_KEY", "test-key");
  try {
    expect(() => resolveFleetModel("gpt-5.6-terra")).toThrow(
      "set LLM_GATEWAY_URL and LLM_GATEWAY_API_KEY",
    );
  } finally {
    vi.unstubAllEnvs();
  }
});

test("resolves a stable catalog model to its first-party provider", () => {
  const resolved = resolveFleetModel("gpt-5.6-terra", GATEWAY);
  expect(resolved.id).toBe("gpt-5.6-terra");
  expect(resolved.runtime.service).toBe("pr-fleet-controller");
});

test("fails visibly when the catalog route is missing", () => {
  expect(() => resolveFleetModel("not-a-catalog-model", GATEWAY)).toThrow(
    "Unknown model id",
  );
});
