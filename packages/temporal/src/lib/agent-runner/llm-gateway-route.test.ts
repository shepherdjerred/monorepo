import { hostname } from "node:os";
import { describe, expect, test } from "vitest";
import { codexApiAuth, codexCredentialInput } from "./llm-gateway-route.ts";

const GATEWAY = {
  LLM_GATEWAY_URL: "http://llm-gateway.llm-gateway.svc.cluster.local:7480/",
  LLM_GATEWAY_API_KEY: "gw_fixture_virtualkey",
  LLM_GATEWAY_CALLER: "temporal-agent-worker",
};

describe("codexApiAuth", () => {
  test("prefers the gateway virtual key over every OpenAI key", () => {
    expect(
      codexApiAuth("renovate-proposal", {
        ...GATEWAY,
        OPENAI_API_KEY: "sk-shared",
        OPENAI_API_KEY_RENOVATE_PROPOSAL: "sk-scoped",
        ENVIRONMENT: "production",
      }),
    ).toEqual({
      kind: "llm-gateway",
      url: "http://llm-gateway.llm-gateway.svc.cluster.local:7480",
      apiKey: "gw_fixture_virtualkey",
      workload: "renovate-proposal",
    });
  });

  test("uses the job's own OpenAI key only without gateway configuration", () => {
    expect(
      codexApiAuth("homelab-audit", {
        OPENAI_API_KEY_HOMELAB_AUDIT: "sk-scoped",
        OPENAI_API_KEY: "sk-shared",
      }),
    ).toEqual({ kind: "openai-api-key", apiKey: "sk-scoped" });
  });

  test("fails fast when production has neither the gateway nor the job key", () => {
    expect(() =>
      codexApiAuth("homelab-audit", {
        OPENAI_API_KEY: "sk-shared",
        TEMPORAL_NAMESPACE: "prod",
      }),
    ).toThrow("OPENAI_API_KEY_HOMELAB_AUDIT is required for homelab-audit");
  });

  test("refuses a half-configured gateway instead of falling back", () => {
    expect(() =>
      codexApiAuth("homelab-audit", {
        LLM_GATEWAY_URL: GATEWAY.LLM_GATEWAY_URL,
        OPENAI_API_KEY_HOMELAB_AUDIT: "sk-scoped",
      }),
    ).toThrow("missing LLM_GATEWAY_API_KEY");
  });
});

describe("codexCredentialInput", () => {
  test("attributes gateway turns to the agent runner and the job", () => {
    expect(
      codexCredentialInput({
        kind: "llm-gateway",
        url: "http://llm-gateway:7480",
        apiKey: "gw_fixture_virtualkey",
        workload: "homelab-audit",
      }),
    ).toEqual({
      gateway: {
        url: "http://llm-gateway:7480",
        apiKey: "gw_fixture_virtualkey",
        caller: "temporal-agent-runner",
      },
      attribution: { host: hostname(), workload: "homelab-audit" },
    });
  });

  test("refuses direct OpenAI API keys because Codex is gateway-only", () => {
    expect(() =>
      codexCredentialInput({ kind: "openai-api-key", apiKey: "sk-fixture" }),
    ).toThrow("LLM gateway credentials");
  });
});
