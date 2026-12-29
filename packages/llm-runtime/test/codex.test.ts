import { describe, expect, test, vi } from "vitest";
import {
  checkCodexModelAccess,
  createCodexConfig,
} from "@shepherdjerred/llm-runtime";

describe("Codex SDK configuration through the LLM gateway", () => {
  const gateway = {
    url: "http://llm-gateway.llm-gateway.svc.cluster.local:7480/",
    apiKey: "gw_fixture_virtualkey",
    caller: "temporal-agent-runner",
  };

  test("routes Codex through a Responses provider that carries the virtual key", () => {
    const config = createCodexConfig({
      gateway,
      attribution: { host: "agent-worker-0", workload: "agent-task" },
      modelId: "gpt-5.6-luna",
      env: { CODEX_HOME: "/tmp/codex" },
    });
    expect(config.catalogModelId).toBe("gpt-5.6-luna");
    expect(config.routeModelId).toBe("gpt-5.6-luna");
    expect(config.codexOptions).toEqual({
      // The SDK exports `apiKey` as CODEX_API_KEY, which `env_key` names.
      apiKey: "gw_fixture_virtualkey",
      env: { CODEX_HOME: "/tmp/codex" },
      config: {
        model_provider: "llm-gateway",
        model_providers: {
          "llm-gateway": {
            name: "llm-gateway",
            base_url:
              "http://llm-gateway.llm-gateway.svc.cluster.local:7480/openai/v1",
            env_key: "CODEX_API_KEY",
            wire_api: "responses",
            http_headers: {
              "X-LLM-Caller": "temporal-agent-runner",
              "X-LLM-Host": "agent-worker-0",
              "X-LLM-Workload": "agent-task",
            },
          },
        },
      },
    });
    // `openai_base_url` would keep the built-in provider's WebSocket attempts.
    expect(config.codexOptions).not.toHaveProperty("baseUrl");
  });

  test("omits attribution headers nobody supplied", () => {
    const config = createCodexConfig({
      gateway: { url: gateway.url, apiKey: gateway.apiKey },
      modelId: "gpt-5.6-luna",
    });
    expect(config.codexOptions.config).toMatchObject({
      model_providers: { "llm-gateway": { http_headers: {} } },
    });
    expect(config.codexOptions).not.toHaveProperty("env");
  });

  test("refuses incomplete gateway credentials and models Codex cannot serve", () => {
    expect(() =>
      createCodexConfig({
        gateway: { url: " ", apiKey: gateway.apiKey },
        modelId: "gpt-5.6-luna",
      }),
    ).toThrow("non-empty url and apiKey");
    expect(() =>
      createCodexConfig({
        gateway: { url: gateway.url, apiKey: "   " },
        modelId: "gpt-5.6-luna",
      }),
    ).toThrow("non-empty url and apiKey");
    expect(() =>
      createCodexConfig({ gateway, modelId: "claude-sonnet-5" }),
    ).toThrow("routes to anthropic");
    expect(() => createCodexConfig({ gateway, modelId: "gpt-9000" })).toThrow(
      "Unknown model id",
    );
    expect(() =>
      createCodexConfig({ gateway, modelId: "text-embedding-3-small" }),
    ).toThrow("not language");
  });

  test("checks model access through the gateway with its virtual key", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ id: "gpt-5.6-luna" }));
    await checkCodexModelAccess({ gateway, modelId: "gpt-5.6-luna" }, request);
    expect(request).toHaveBeenCalledWith(
      "http://llm-gateway.llm-gateway.svc.cluster.local:7480/openai/v1/models/gpt-5.6-luna",
      expect.objectContaining({
        headers: {
          Authorization: "Bearer gw_fixture_virtualkey",
          "X-LLM-Caller": "temporal-agent-runner",
        },
        signal: expect.any(AbortSignal),
      }),
    );
  });

  test("does not expose the virtual key in gateway errors", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(gateway.apiKey, { status: 403 }));
    const check = checkCodexModelAccess(
      { gateway, modelId: "gpt-5.6-luna" },
      request,
    );
    await expect(check).rejects.toThrow(
      "OpenAI model access through the LLM gateway failed (HTTP 403)",
    );
    await expect(
      checkCodexModelAccess({ gateway, modelId: "gpt-5.6-luna" }, request),
    ).rejects.not.toThrow(gateway.apiKey);
  });

  test("rejects a response for a different model", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ id: "other-model" }));
    await expect(
      checkCodexModelAccess({ gateway, modelId: "gpt-5.6-luna" }, request),
    ).rejects.toThrow("different model");
  });

  test("validates the catalog before contacting the gateway", async () => {
    const request = vi.fn<typeof fetch>();
    await expect(
      checkCodexModelAccess({ gateway, modelId: "claude-sonnet-5" }, request),
    ).rejects.toThrow("routes to anthropic");
    expect(request).not.toHaveBeenCalled();
  });
});
