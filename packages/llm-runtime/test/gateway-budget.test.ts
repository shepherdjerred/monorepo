import { APICallError, generateText } from "ai";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  AudioTranscriptionError,
  createAudioTranscription,
  createLlmRuntime,
  createTextModeration,
  GatewayBudgetExceededError,
  gatewayBudgetExceededFrom,
  gatewayBudgetExceededIn,
  generateValidatedObject,
  StructuredOutputTransportError,
} from "@shepherdjerred/llm-runtime";
import { createAnthropicBatchClient } from "@shepherdjerred/llm-runtime/batch";

const BUDGET_CASES = [
  {
    name: "virtual-key budget",
    model: "gpt-6-luna",
    scope: "virtual_key",
    period: "daily",
    owner: "key 'scout-prod-text'",
    message:
      "budget exceeded: daily budget hard limit ($10.0000) reached for key 'scout-prod-text' (spent $10.0500)",
  },
  {
    name: "shared-provider budget",
    model: "claude-opus-5-5",
    scope: "provider",
    period: "monthly",
    owner: "provider 'anthropic'",
    message:
      "budget exceeded: monthly budget hard limit ($25.0000) reached for provider 'anthropic' (spent $25.0500)",
  },
  {
    name: "shared-global budget",
    model: "gemini-4-neon",
    scope: "global",
    period: "weekly",
    owner: "all providers",
    message:
      "budget exceeded: weekly budget hard limit ($100.0000) reached for all providers (spent $100.5000)",
  },
] as const;

function budgetExceededRuntime(message: string) {
  let requests = 0;
  const runtime = createLlmRuntime({
    credentials: {
      gateway: { url: "http://llm-gateway:7480", apiKey: "own-key" },
    },
    service: "test",
    appName: "test",
    fetch: () => {
      requests += 1;
      return Promise.resolve(
        Response.json(
          { error: { code: "budget_exceeded", message } },
          { status: 429 },
        ),
      );
    },
  });
  return { runtime, requests: () => requests };
}

async function failure(run: Promise<unknown>): Promise<unknown> {
  try {
    await run;
  } catch (error: unknown) {
    return error;
  }
  throw new Error("expected the call to fail");
}

describe("llm-gateway HTTP 429 budget_exceeded handling", () => {
  test.each(BUDGET_CASES)(
    "$name on $model fails once with a typed non-retryable error",
    async ({ model, scope, period, owner, message }) => {
      const { runtime, requests } = budgetExceededRuntime(message);
      const error = await failure(
        generateText({
          model: runtime.languageModel(model),
          prompt: "hi",
          maxRetries: 2,
          ...runtime.callOptions({ workload: "scout-explore" }),
        }),
      );
      expect(error).toBeInstanceOf(GatewayBudgetExceededError);
      expect(APICallError.isInstance(error)).toBe(true);
      expect(error).toMatchObject({
        code: "budget_exceeded",
        statusCode: 429,
        isRetryable: false,
        scope,
        period,
        owner,
      });
      expect(requests()).toBe(1);
    },
  );

  test("is not retried by structured output on first attempt and preserves prior attempt usage on repair", async () => {
    const budgetMessage =
      "budget exceeded: daily budget hard limit ($5.0000) reached for key 'scout-prod-text' (spent $5.0100)";
    const { runtime, requests } = budgetExceededRuntime(budgetMessage);
    const firstAttemptError = await failure(
      generateValidatedObject(runtime, {
        model: "gpt-6-luna",
        workload: "scout-explore",
        prompt: "hi",
        schema: z.object({ ok: z.boolean() }),
        schemaName: "ok",
        maxOutputTokens: 100,
      }),
    );
    expect(firstAttemptError).toBeInstanceOf(GatewayBudgetExceededError);
    expect(gatewayBudgetExceededFrom(firstAttemptError)).toMatchObject({
      scope: "virtual_key",
      period: "daily",
    });
    expect(requests()).toBe(1);

    let repairCalls = 0;
    const repairRuntime = createLlmRuntime({
      credentials: {
        gateway: { url: "http://llm-gateway:7480", apiKey: "own-key" },
      },
      service: "test",
      appName: "test",
      fetch: () => {
        repairCalls += 1;
        if (repairCalls === 1) {
          return Promise.resolve(
            Response.json({
              id: "resp_1",
              object: "response",
              model: "gpt-6-luna",
              status: "completed",
              output: [
                {
                  type: "message",
                  id: "msg_1",
                  role: "assistant",
                  status: "completed",
                  content: [
                    {
                      type: "output_text",
                      text: JSON.stringify({ wrong: 1 }),
                      annotations: [],
                    },
                  ],
                },
              ],
              usage: {
                input_tokens: 15,
                input_tokens_details: {
                  cached_tokens: 0,
                  cache_write_tokens: 0,
                },
                output_tokens: 5,
                output_tokens_details: { reasoning_tokens: 0 },
                total_tokens: 20,
              },
            }),
          );
        }
        return Promise.resolve(
          Response.json(
            { error: { code: "budget_exceeded", message: budgetMessage } },
            { status: 429 },
          ),
        );
      },
    });
    const repairError = await failure(
      generateValidatedObject(repairRuntime, {
        model: "gpt-6-luna",
        workload: "scout-explore",
        prompt: "hi",
        schema: z.object({ ok: z.boolean() }),
        schemaName: "ok",
        maxOutputTokens: 100,
      }),
    );
    expect(repairError).toBeInstanceOf(StructuredOutputTransportError);
    if (!(repairError instanceof StructuredOutputTransportError)) {
      throw new TypeError("expected StructuredOutputTransportError");
    }
    expect(repairError.usage.tokens.input).toBe(15);
    expect(repairError.attempts).toHaveLength(1);
    expect(repairError.attempts[0]?.outcome).toBe("semantic-error");
    expect(gatewayBudgetExceededFrom(repairError)).toBeInstanceOf(
      GatewayBudgetExceededError,
    );
    expect(repairCalls).toBe(2);
  });

  test("preserves transient HTTP 429 rate limits for normal SDK retries without consuming their body", async () => {
    let calls = 0;
    const runtime = createLlmRuntime({
      credentials: {
        gateway: { url: "http://llm-gateway:7480", apiKey: "own-key" },
      },
      service: "test",
      appName: "test",
      fetch: () => {
        calls += 1;
        if (calls === 1) {
          return Promise.resolve(
            Response.json(
              {
                error: {
                  code: "rate_limited",
                  message:
                    "rate limited: RPM limit (60/min) exceeded for key 'scout-prod-text'",
                },
              },
              { status: 429, headers: { "retry-after": "0" } },
            ),
          );
        }
        return Promise.resolve(
          Response.json({
            id: "resp_ok",
            object: "response",
            model: "gpt-6-luna",
            status: "completed",
            output: [
              {
                type: "message",
                id: "msg_ok",
                role: "assistant",
                status: "completed",
                content: [{ type: "output_text", text: "ok", annotations: [] }],
              },
            ],
            usage: {
              input_tokens: 4,
              input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
              output_tokens: 1,
              output_tokens_details: { reasoning_tokens: 0 },
              total_tokens: 5,
            },
          }),
        );
      },
    });
    const result = await generateText({
      model: runtime.languageModel("gpt-6-luna"),
      prompt: "hi",
      maxRetries: 2,
      ...runtime.callOptions({ workload: "scout-explore" }),
    });
    expect(result.text).toBe("ok");
    expect(calls).toBe(2);
  });
});

describe("llm-gateway budget_exceeded across batch, audio, moderation, and CLI errors", () => {
  test("surfaces Anthropic batch budget reservations as GatewayBudgetExceededError", async () => {
    const client = createAnthropicBatchClient({
      credentials: {
        gateway: { url: "http://llm-gateway:7480", apiKey: "own-key" },
      },
      fetch: () =>
        Promise.resolve(
          Response.json(
            {
              error: {
                code: "budget_exceeded",
                message:
                  "budget exceeded: Anthropic batch estimate $2.5000 exceeds remaining global budget $1.0000",
              },
            },
            { status: 429 },
          ),
        ),
    });
    const error = await failure(
      client.submit([
        {
          customId: "batch-1",
          model: "claude-sonnet-5-5",
          messages: [{ role: "user", content: "hi" }],
          maxTokens: 64,
        },
      ]),
    );
    expect(error).toBeInstanceOf(GatewayBudgetExceededError);
    expect(error).toMatchObject({
      code: "budget_exceeded",
      scope: "global",
      statusCode: 429,
      isRetryable: false,
    });
  });

  test("attaches GatewayBudgetExceededError cause on audio transcription HTTP 429", async () => {
    const transcribe = createAudioTranscription({
      credentials: {
        gateway: { url: "http://llm-gateway:7480", apiKey: "own-key" },
      },
      fetcher: () =>
        Promise.resolve(
          Response.json(
            {
              error: {
                code: "budget_exceeded",
                message:
                  "budget exceeded: daily budget hard limit ($2.0000) reached for key 'streambot' (spent $2.0100)",
              },
            },
            { status: 429 },
          ),
        ),
    });
    const error = await failure(
      transcribe({
        audioBytes: new Uint8Array([1, 2]),
        audioMimeType: "audio/mp4",
        filename: "note.m4a",
      }),
    );
    expect(error).toBeInstanceOf(AudioTranscriptionError);
    expect(gatewayBudgetExceededFrom(error)).toMatchObject({
      scope: "virtual_key",
      period: "daily",
      owner: "key 'streambot'",
    });
  });

  test("does not leak private text when only error.code is budget_exceeded", async () => {
    const classify = createTextModeration({
      credentials: {
        gateway: { url: "http://llm-gateway:7480", apiKey: "own-key" },
      },
      fetcher: () =>
        Promise.resolve(
          Response.json(
            {
              error: {
                code: "budget_exceeded",
                message: "private upstream billing secret",
              },
            },
            { status: 429 },
          ),
        ),
    });
    const error = await failure(classify("hello"));
    expect(String(error)).toContain("LLM gateway budget exceeded");
    expect(String(error)).not.toContain("private upstream billing secret");
    expect(gatewayBudgetExceededFrom(error)).toMatchObject({
      code: "budget_exceeded",
      scope: "unknown",
    });
  });

  test("recognizes wrapped CLI budget errors and ignores transient 429 payloads", () => {
    const codex = new Error("Codex Agent SDK run failed", {
      cause: new Error(
        "unexpected status 429 Too Many Requests: budget exceeded: monthly budget hard limit ($25.0000) reached for provider 'openai' (spent $25.0500), url: http://llm-gateway:7480/openai/v1/responses",
      ),
    });
    expect(gatewayBudgetExceededFrom(codex)).toMatchObject({
      code: "budget_exceeded",
      scope: "provider",
      period: "monthly",
      owner: "provider 'openai'",
    });

    for (const transient of [
      JSON.stringify({
        error: {
          code: "rate_limited",
          message: "rate limited: RPM limit (60/min) exceeded for key 'foo'",
        },
      }),
      JSON.stringify({
        error: {
          code: "rate_limit_exceeded",
          type: "requests",
          message: "Rate limit reached for gpt-6-luna",
        },
      }),
      JSON.stringify({
        type: "error",
        error: {
          type: "rate_limit_error",
          message:
            "Number of request tokens has exceeded your per-minute limit",
        },
      }),
      JSON.stringify({
        error: {
          code: 429,
          status: "RESOURCE_EXHAUSTED",
          message: "Quota exceeded for quota metric",
        },
      }),
      "429 Too Many Requests",
      "budget exceeded",
    ]) {
      expect(gatewayBudgetExceededIn(transient)).toBeUndefined();
    }
  });
});
