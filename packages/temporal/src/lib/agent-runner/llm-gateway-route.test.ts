import { describe, expect, test } from "vitest";
import {
  claudeLlmProxyEnvironment,
  claudeLlmProxyInput,
  claudeLlmProxyRoute,
  codexApiAuth,
} from "./llm-gateway-route.ts";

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
      codexApiAuth("agent-task", {
        OPENAI_API_KEY_AGENT_TASK: "sk-scoped",
        OPENAI_API_KEY: "sk-shared",
      }),
    ).toEqual({ kind: "openai-api-key", apiKey: "sk-scoped" });
  });

  test("fails fast when production has neither the gateway nor the job key", () => {
    expect(() =>
      codexApiAuth("agent-task", {
        OPENAI_API_KEY: "sk-shared",
        TEMPORAL_NAMESPACE: "prod",
      }),
    ).toThrow("OPENAI_API_KEY_AGENT_TASK is required for agent-task");
  });

  test("refuses a half-configured gateway instead of falling back", () => {
    expect(() =>
      codexApiAuth("agent-task", {
        LLM_GATEWAY_URL: GATEWAY.LLM_GATEWAY_URL,
        OPENAI_API_KEY_AGENT_TASK: "sk-scoped",
      }),
    ).toThrow("missing LLM_GATEWAY_API_KEY");
  });
});

describe("claudeLlmProxyRoute", () => {
  const route = {
    AGENT_LLM_PROXY_URL:
      "http://temporal-agent-runner@llm-proxy.llm-gateway.svc.cluster.local:8080",
    AGENT_LLM_PROXY_CA_FILE: "/etc/llm-gateway-ca/ca.pem",
  };

  test("is absent when the worker routes Claude directly", () => {
    expect(claudeLlmProxyRoute({ PATH: "/bin" })).toBeUndefined();
  });

  test("reads the proxy URL and the public CA file together", () => {
    expect(claudeLlmProxyRoute(route)).toEqual({
      url: route.AGENT_LLM_PROXY_URL,
      caCertificateFile: route.AGENT_LLM_PROXY_CA_FILE,
    });
  });

  test("refuses a partial route", () => {
    expect(() =>
      claudeLlmProxyRoute({ AGENT_LLM_PROXY_URL: route.AGENT_LLM_PROXY_URL }),
    ).toThrow("missing AGENT_LLM_PROXY_CA_FILE");
    expect(() =>
      claudeLlmProxyRoute({
        AGENT_LLM_PROXY_CA_FILE: route.AGENT_LLM_PROXY_CA_FILE,
      }),
    ).toThrow("missing AGENT_LLM_PROXY_URL");
  });

  test("requires a caller host and never a password", () => {
    expect(() =>
      claudeLlmProxyRoute({
        ...route,
        AGENT_LLM_PROXY_URL: "http://llm-proxy.llm-gateway.svc:8080",
      }),
    ).toThrow("naming the caller host");
    expect(() =>
      claudeLlmProxyRoute({
        ...route,
        AGENT_LLM_PROXY_URL:
          "http://agent:secret@llm-proxy.llm-gateway.svc:8080",
      }),
    ).toThrow("never a password");
    expect(() =>
      claudeLlmProxyRoute({
        ...route,
        AGENT_LLM_PROXY_URL: "https://agent@llm-proxy.llm-gateway.svc:8080",
      }),
    ).toThrow("http:// proxy URL");
  });
});

describe("claudeLlmProxyInput", () => {
  const route = {
    AGENT_LLM_PROXY_URL: "http://temporal-agent-runner@llm-proxy:8080",
    AGENT_LLM_PROXY_CA_FILE: "/etc/llm-gateway-ca/ca.pem",
  };

  test("routes only Claude turns, and only when the worker defines a route", () => {
    expect(claudeLlmProxyInput({ provider: "claude" }, route)).toEqual({
      llmProxy: {
        url: route.AGENT_LLM_PROXY_URL,
        caCertificateFile: route.AGENT_LLM_PROXY_CA_FILE,
      },
    });
    expect(claudeLlmProxyInput({ provider: "codex" }, route)).toEqual({});
    expect(claudeLlmProxyInput({ provider: "claude" }, {})).toEqual({});
  });
});

describe("claudeLlmProxyEnvironment", () => {
  test("keeps in-cluster traffic off the proxy and trusts only the gateway CA", () => {
    expect(
      claudeLlmProxyEnvironment(
        {
          url: "http://temporal-agent-runner@llm-proxy:8080",
          caCertificateFile: "/etc/llm-gateway-ca/ca.pem",
        },
        " .svc ,metadata.internal,",
      ),
    ).toEqual({
      HTTPS_PROXY: "http://temporal-agent-runner@llm-proxy:8080",
      NO_PROXY: "localhost,127.0.0.1,::1,.svc,.cluster.local,metadata.internal",
      NODE_EXTRA_CA_CERTS: "/etc/llm-gateway-ca/ca.pem",
    });
  });
});
