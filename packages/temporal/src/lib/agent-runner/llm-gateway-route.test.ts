import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  claudeLlmProxyEnvironment,
  claudeLlmProxyRoute,
  codexApiAuth,
  codexCredentialInput,
  withClaudeLlmProxy,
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

let tempDir = "";
let validCaFile = "";
let invalidCaFile = "";
let missingCaFile = "";

beforeAll(async () => {
  tempDir = await mkdtemp(path.join(tmpdir(), "llm-gateway-route-"));
  validCaFile = path.join(tempDir, "ca.pem");
  invalidCaFile = path.join(tempDir, "not-a-cert.pem");
  missingCaFile = path.join(tempDir, "missing.pem");
  await writeFile(
    validCaFile,
    "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n",
  );
  await writeFile(invalidCaFile, "not a certificate\n");
});

afterAll(async () => {
  if (tempDir !== "") {
    await rm(tempDir, { recursive: true, force: true });
  }
});

function getRoute() {
  return {
    AGENT_LLM_PROXY_URL:
      "http://temporal-agent-runner@llm-proxy.llm-gateway.svc.cluster.local:8080",
    AGENT_LLM_PROXY_CA_FILE: validCaFile,
  };
}

describe("claudeLlmProxyRoute", () => {
  test("is absent when the worker routes Claude directly", async () => {
    expect(await claudeLlmProxyRoute({ PATH: "/bin" })).toBeUndefined();
  });

  test("reads the proxy URL and the public CA file together", async () => {
    const route = getRoute();
    expect(await claudeLlmProxyRoute(route)).toEqual({
      url: route.AGENT_LLM_PROXY_URL,
      caCertificateFile: route.AGENT_LLM_PROXY_CA_FILE,
    });
  });

  test("refuses a missing, unreadable, or non-PEM CA file before admission", async () => {
    const route = getRoute();
    await expect(
      claudeLlmProxyRoute({
        ...route,
        AGENT_LLM_PROXY_CA_FILE: missingCaFile,
      }),
    ).rejects.toThrow("is not readable");
    await expect(
      claudeLlmProxyRoute({
        ...route,
        AGENT_LLM_PROXY_CA_FILE: invalidCaFile,
      }),
    ).rejects.toThrow("does not contain a PEM certificate");
  });

  test("refuses a partial route", async () => {
    const route = getRoute();
    await expect(
      claudeLlmProxyRoute({ AGENT_LLM_PROXY_URL: route.AGENT_LLM_PROXY_URL }),
    ).rejects.toThrow("missing AGENT_LLM_PROXY_CA_FILE");
    await expect(
      claudeLlmProxyRoute({
        AGENT_LLM_PROXY_CA_FILE: route.AGENT_LLM_PROXY_CA_FILE,
      }),
    ).rejects.toThrow("missing AGENT_LLM_PROXY_URL");
  });

  test("requires a caller host and never a password", async () => {
    const route = getRoute();
    await expect(
      claudeLlmProxyRoute({
        ...route,
        AGENT_LLM_PROXY_URL: "http://llm-proxy.llm-gateway.svc:8080",
      }),
    ).rejects.toThrow("naming the caller host");
    await expect(
      claudeLlmProxyRoute({
        ...route,
        AGENT_LLM_PROXY_URL:
          "http://agent:secret@llm-proxy.llm-gateway.svc:8080",
      }),
    ).rejects.toThrow("never a password");
    await expect(
      claudeLlmProxyRoute({
        ...route,
        AGENT_LLM_PROXY_URL: "https://agent@llm-proxy.llm-gateway.svc:8080",
      }),
    ).rejects.toThrow("http:// proxy URL");
  });
});

describe("withClaudeLlmProxy", () => {
  const environment = {
    PATH: "/bin",
    NO_PROXY: "metadata.internal",
    NODE_EXTRA_CA_CERTS: "/var/run/secrets/kubernetes.io/serviceaccount/ca.crt",
  };

  test("sends a Claude chat's HTTPS through the LLM gateway proxy", async () => {
    const route = getRoute();
    expect(await withClaudeLlmProxy("claude", environment, route)).toEqual({
      PATH: "/bin",
      HTTPS_PROXY: route.AGENT_LLM_PROXY_URL,
      NO_PROXY: "localhost,127.0.0.1,::1,.svc,.cluster.local,metadata.internal",
      // Only the public gateway CA: the worker's own bundle is owner-only.
      NODE_EXTRA_CA_CERTS: validCaFile,
    });
  });

  test("leaves Codex chats and workers without a route unchanged", async () => {
    const route = getRoute();
    expect(await withClaudeLlmProxy("codex", environment, route)).toBe(
      environment,
    );
    expect(await withClaudeLlmProxy("claude", environment, {})).toBe(
      environment,
    );
  });

  test("refuses a partial route before the turn is admitted", async () => {
    const route = getRoute();
    await expect(
      withClaudeLlmProxy("claude", environment, {
        AGENT_LLM_PROXY_URL: route.AGENT_LLM_PROXY_URL,
      }),
    ).rejects.toThrow("missing AGENT_LLM_PROXY_CA_FILE");
  });
});

describe("codexCredentialInput", () => {
  test("attributes gateway turns to the agent runner and the job", () => {
    expect(
      codexCredentialInput({
        kind: "llm-gateway",
        url: "http://llm-gateway:7480",
        apiKey: "gw_fixture_virtualkey",
        workload: "agent-task",
      }),
    ).toEqual({
      gateway: {
        url: "http://llm-gateway:7480",
        apiKey: "gw_fixture_virtualkey",
        caller: "temporal-agent-runner",
      },
      attribution: { host: hostname(), workload: "agent-task" },
    });
  });

  test("passes a native key through for local development", () => {
    expect(
      codexCredentialInput({ kind: "openai-api-key", apiKey: "sk-fixture" }),
    ).toEqual({ apiKey: "sk-fixture" });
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
