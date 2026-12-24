import {
  resetGatewayWorkloadKeysForTests,
  takeGatewayWorkloadKeys,
} from "@shepherdjerred/llm-runtime/gateway-workloads";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { isWebResearchEnabled } from "./research-stage.ts";

const researchLlm = () => Promise.reject(new Error("not called"));

beforeEach(() => {
  for (const name of [
    "LLM_GATEWAY_URL",
    "LLM_GATEWAY_API_KEY",
    "OPENAI_API_KEY",
    "OPENAI_API_KEY_RENOVATE_ENRICHMENT",
  ]) {
    vi.stubEnv(name, undefined);
  }
  vi.stubEnv("ENVIRONMENT", "production");
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetGatewayWorkloadKeysForTests();
});

test("is on with only the gateway", () => {
  vi.stubEnv("LLM_GATEWAY_URL", "http://llm-gateway");
  vi.stubEnv("LLM_GATEWAY_API_KEY", "shared");
  expect(isWebResearchEnabled({})).toBe(true);
});

test("is on with only the workload's own gateway key", () => {
  vi.stubEnv("LLM_GATEWAY_URL", "http://llm-gateway");
  takeGatewayWorkloadKeys({
    LLM_GATEWAY_WORKLOADS: "temporal-renovate-enrichment",
    LLM_GATEWAY_API_KEY_TEMPORAL_RENOVATE_ENRICHMENT: "own",
  });
  expect(isWebResearchEnabled({})).toBe(true);
});

test("is on with only the direct key", () => {
  vi.stubEnv("OPENAI_API_KEY_RENOVATE_ENRICHMENT", "direct");
  expect(isWebResearchEnabled({})).toBe(true);
});

test("is off with neither, and another workload's direct key does not count", () => {
  vi.stubEnv("OPENAI_API_KEY", "shared-direct");
  expect(isWebResearchEnabled({})).toBe(false);
});

test("the explicit switch and an injected researcher still decide first", () => {
  expect(isWebResearchEnabled({ researchLlm })).toBe(true);
  expect(isWebResearchEnabled({ enableWebResearch: false, researchLlm })).toBe(
    false,
  );
  vi.stubEnv("OPENAI_API_KEY_RENOVATE_ENRICHMENT", "direct");
  expect(isWebResearchEnabled({ enableWebResearch: false })).toBe(false);
});
