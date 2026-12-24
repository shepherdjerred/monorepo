import { generateText } from "ai";
import { describe, expect, test } from "vitest";
import {
  createLlmRuntime,
  createTextModeration,
  generateValidatedObject,
} from "@shepherdjerred/llm-runtime";
import {
  gatewayDenialFrom,
  GatewayDenialError,
} from "@shepherdjerred/llm-runtime/gateway-denial";
import { z } from "zod";

function deniedRuntime(kind: "model" | "provider", target: string) {
  const authorizations: string[] = [];
  const runtime = createLlmRuntime({
    credentials: {
      gateway: { url: "http://llm-gateway:7480", apiKey: "own-key" },
      openai: { apiKey: "direct-key" },
    },
    service: "test",
    appName: "test",
    fetch: (_input, init) => {
      const headers = new Headers(init?.headers);
      authorizations.push(
        headers.get("authorization") ??
          headers.get("x-api-key") ??
          headers.get("x-goog-api-key") ??
          "",
      );
      return Promise.resolve(
        Response.json(
          {
            error: {
              code: "forbidden",
              message: `forbidden: virtual key 'scout-prod-text' is not permitted to use ${kind} '${target}'`,
            },
          },
          { status: 403 },
        ),
      );
    },
  });
  return { runtime, authorizations };
}

async function failure(run: Promise<unknown>): Promise<unknown> {
  try {
    await run;
  } catch (error: unknown) {
    return error;
  }
  throw new Error("expected the call to fail");
}

describe("a model the workload's key does not allow", () => {
  test.each([
    ["gpt-6-luna", "model", "gpt-6-luna"],
    ["claude-opus-5-5", "provider", "anthropic"],
    ["gemini-4-neon", "provider", "google"],
  ] as const)(
    "%s fails once, names both, and tries no other key",
    async (model, kind, target) => {
      const { runtime, authorizations } = deniedRuntime(kind, target);
      const error = await failure(
        generateText({
          model: runtime.languageModel(model),
          prompt: "hi",
          maxRetries: 2,
          ...runtime.callOptions({ workload: "scout-explore" }),
        }),
      );
      expect(error).toBeInstanceOf(GatewayDenialError);
      expect(error).toMatchObject({ workload: "scout-prod-text", model });
      expect(String(error)).toContain(
        `LLM gateway key "scout-prod-text" does not allow model "${model}"`,
      );
      expect(authorizations).toHaveLength(1);
      expect(authorizations[0]).toContain("own-key");
    },
  );

  test("is not retried by structured output either", async () => {
    const { runtime, authorizations } = deniedRuntime("model", "gpt-6-luna");
    const error = await failure(
      generateValidatedObject(runtime, {
        model: "gpt-6-luna",
        workload: "scout-explore",
        prompt: "hi",
        schema: z.object({ ok: z.boolean() }),
        schemaName: "ok",
        maxOutputTokens: 100,
      }),
    );
    expect(gatewayDenialFrom(error)).toMatchObject({ model: "gpt-6-luna" });
    expect(authorizations).toHaveLength(1);
  });

  test("is named by moderation, which hides every other provider message", async () => {
    const classify = createTextModeration({
      credentials: { gateway: { url: "http://gw:7480", apiKey: "own-key" } },
      fetcher: () =>
        Promise.resolve(
          Response.json(
            {
              error: {
                message:
                  "forbidden: virtual key 'storm-brain' is not permitted to use model 'omni-moderation-latest'",
              },
            },
            { status: 403 },
          ),
        ),
    });
    await expect(classify("text")).rejects.toThrow(
      'key "storm-brain" does not allow model "omni-moderation-latest"',
    );
  });

  test("is found in the text another client reports", () => {
    const codex = new Error("Codex run failed", {
      cause: new Error(
        "unexpected status 403 Forbidden: forbidden: virtual key 'temporal-deps-summary' is not permitted to use model 'gpt-6-luna', url: http://x",
      ),
    });
    expect(gatewayDenialFrom(codex)).toMatchObject({
      workload: "temporal-deps-summary",
      model: "gpt-6-luna",
    });
    expect(gatewayDenialFrom(new Error("403 Forbidden"))).toBeUndefined();
  });
});
