import { describe, expect, test } from "vitest";
import { gatewayCredentialsFromEnv } from "@shepherdjerred/llm-runtime/credentials";
import {
  providerCredentialsFromEnv,
  requireCredentialsFor,
  type GatewayCredentials,
} from "@shepherdjerred/llm-runtime";

const FEDERATION = {
  ANTHROPIC_IDENTITY_TOKEN_FILE: "/var/run/secrets/anthropic.com/token",
  ANTHROPIC_FEDERATION_RULE_ID: "fdrl_x",
  ANTHROPIC_ORGANIZATION_ID: "org",
  ANTHROPIC_SERVICE_ACCOUNT_ID: "svac_x",
};

describe("provider credentials from the environment", () => {
  test("a provider with no configuration is simply absent", () => {
    expect(providerCredentialsFromEnv({})).toEqual({});
  });

  test("reads each provider independently", () => {
    const credentials = providerCredentialsFromEnv({
      OPENAI_API_KEY: "sk-openai",
      ANTHROPIC_API_KEY: "sk-ant",
      GEMINI_API_KEY: "gemini-key",
    });
    expect(credentials.openai).toEqual({ apiKey: "sk-openai" });
    expect(credentials.anthropic).toEqual({ kind: "apiKey", apiKey: "sk-ant" });
    expect(credentials.google).toEqual({ apiKey: "gemini-key" });
  });

  test("federation wins over a leftover static key", () => {
    // The Anthropic SDKs rank the key highest and let it shadow federation.
    // Here the deliberate ordering is the other way round.
    const credentials = providerCredentialsFromEnv({
      ...FEDERATION,
      ANTHROPIC_API_KEY: "sk-ant-leftover",
    });
    expect(credentials.anthropic).toMatchObject({ kind: "federation" });
  });

  test("a partially configured federation fails instead of falling back", () => {
    expect(() =>
      providerCredentialsFromEnv({
        ANTHROPIC_FEDERATION_RULE_ID: "fdrl_x",
        ANTHROPIC_API_KEY: "sk-ant",
      }),
    ).toThrow("partially configured");
  });

  test("blank values count as absent, not as empty credentials", () => {
    expect(
      providerCredentialsFromEnv({
        OPENAI_API_KEY: "   ",
        LLM_GATEWAY_URL: "  ",
        LLM_GATEWAY_API_KEY: "",
      }),
    ).toEqual({});
  });

  test("reads gateway credentials, strips trailing slashes, and keeps direct keys as fallback", () => {
    const withCaller = providerCredentialsFromEnv({
      LLM_GATEWAY_URL: "http://llm-gateway.internal:8080///",
      LLM_GATEWAY_API_KEY: "gw-test-key",
      LLM_GATEWAY_CALLER: "scout-backend",
      OPENAI_API_KEY: "sk-openai",
    });
    expect(withCaller.gateway).toEqual({
      url: "http://llm-gateway.internal:8080",
      apiKey: "gw-test-key",
      caller: "scout-backend",
    });
    expect(withCaller.openai).toEqual({ apiKey: "sk-openai" });

    const withoutCaller = providerCredentialsFromEnv({
      LLM_GATEWAY_URL: "http://llm-gateway.internal:8080",
      LLM_GATEWAY_API_KEY: "gw-test-key",
    });
    expect(withoutCaller.gateway).toEqual({
      url: "http://llm-gateway.internal:8080",
      apiKey: "gw-test-key",
    });
  });

  test("reads LLM_GATEWAY_HOST and lets a process default its own caller", () => {
    const env = {
      LLM_GATEWAY_URL: "https://llm-gateway.example.ts.net",
      LLM_GATEWAY_API_KEY: "gw-test-key",
      LLM_GATEWAY_HOST: " jerred-desktop ",
    };
    expect(
      providerCredentialsFromEnv(env, { caller: "monarch" }).gateway,
    ).toEqual({
      url: "https://llm-gateway.example.ts.net",
      apiKey: "gw-test-key",
      caller: "monarch",
      host: "jerred-desktop",
    });
    expect(
      providerCredentialsFromEnv(
        { ...env, LLM_GATEWAY_CALLER: "monarch-override" },
        { caller: "monarch" },
      ).gateway?.caller,
    ).toBe("monarch-override");
    expect(providerCredentialsFromEnv({}, { caller: "monarch" })).toEqual({});
  });

  test("fails loudly when only one of LLM_GATEWAY_URL or LLM_GATEWAY_API_KEY is set", () => {
    expect(() =>
      providerCredentialsFromEnv({
        LLM_GATEWAY_URL: "http://llm-gateway.internal:8080",
        OPENAI_API_KEY: "sk-openai",
      }),
    ).toThrow("missing LLM_GATEWAY_API_KEY");

    expect(() =>
      providerCredentialsFromEnv({
        LLM_GATEWAY_API_KEY: "gw-test-key",
        OPENAI_API_KEY: "sk-openai",
      }),
    ).toThrow("missing LLM_GATEWAY_URL");

    expect(() =>
      providerCredentialsFromEnv({
        LLM_GATEWAY_URL: "///",
        LLM_GATEWAY_API_KEY: "gw-test-key",
      }),
    ).toThrow("missing LLM_GATEWAY_URL");
  });
});

describe("requireCredentialsFor", () => {
  test("passes when the model's provider is configured", () => {
    expect(() => {
      requireCredentialsFor("gpt-5.6-luna", { openai: { apiKey: "sk" } });
    }).not.toThrow();
  });

  test("accepts gateway credentials for OpenAI, Anthropic, and Google models", () => {
    const gateway: GatewayCredentials = {
      url: "http://llm-gateway.internal:8080",
      apiKey: "gw-test-key",
      caller: "scout-cli",
    };
    expect(() => {
      requireCredentialsFor("gpt-5.6-luna", { gateway });
    }).not.toThrow();
    expect(() => {
      requireCredentialsFor("claude-sonnet-5", { gateway });
    }).not.toThrow();
    expect(() => {
      requireCredentialsFor("gemini-3.8-flash", { gateway });
    }).not.toThrow();
  });

  test("rejects empty gateway credentials when no direct credentials exist", () => {
    expect(() => {
      requireCredentialsFor("gpt-5.6-luna", {
        gateway: { url: "  ", apiKey: "gw-test-key" },
      });
    }).toThrow("set OPENAI_API_KEY");
  });

  test("names the provider and the variable when it is not", () => {
    expect(() => {
      requireCredentialsFor("claude-sonnet-5", { openai: { apiKey: "sk" } });
    }).toThrow("routes to anthropic, but no anthropic credentials");
    expect(() => {
      requireCredentialsFor("gpt-5.6-luna", {});
    }).toThrow("set OPENAI_API_KEY");
  });
});

describe("gateway-only credentials for scripts", () => {
  const direct = {
    ...FEDERATION,
    OPENAI_API_KEY: "sk-openai",
    ANTHROPIC_API_KEY: "sk-ant",
    GEMINI_API_KEY: "gemini-key",
  };

  test("returns only the gateway, never a direct provider key", () => {
    expect(
      gatewayCredentialsFromEnv(
        {
          ...direct,
          LLM_GATEWAY_URL: "https://llm-gateway.example.test/",
          LLM_GATEWAY_API_KEY: "gw-test-key",
        },
        { caller: "monarch" },
      ),
    ).toEqual({
      gateway: {
        url: "https://llm-gateway.example.test",
        apiKey: "gw-test-key",
        caller: "monarch",
      },
    });
  });

  test("direct keys alone stop with an error naming both gateway settings", () => {
    expect(() => gatewayCredentialsFromEnv(direct)).toThrow(
      "LLM gateway is not configured; set LLM_GATEWAY_URL and LLM_GATEWAY_API_KEY",
    );
  });

  test("a half-configured gateway names the missing setting", () => {
    expect(() =>
      gatewayCredentialsFromEnv({
        ...direct,
        LLM_GATEWAY_URL: "https://llm-gateway.example.test",
      }),
    ).toThrow("missing LLM_GATEWAY_API_KEY");
    expect(() =>
      gatewayCredentialsFromEnv({ ...direct, LLM_GATEWAY_API_KEY: "gw" }),
    ).toThrow("missing LLM_GATEWAY_URL");
  });
});
