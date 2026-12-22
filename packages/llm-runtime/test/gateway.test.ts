import { embed, generateText } from "ai";
import { describe, expect, test } from "vitest";
import {
  AudioTranscriptionError,
  createAudioTranscription,
  createLlmRuntime,
  createTextModeration,
  TextModerationError,
  type GatewayCredentials,
  type ProviderCredentials,
} from "@shepherdjerred/llm-runtime";
import { createAnthropicBatchClient } from "#src/batch.ts";

type CapturedCall = {
  url: string;
  headers: Headers;
};

function requestUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
}

function captureFetcher(respond: (call: CapturedCall) => Response) {
  const calls: CapturedCall[] = [];
  const fetcher = (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ): Promise<Response> => {
    const call: CapturedCall = {
      url: requestUrl(input),
      headers: new Headers(init?.headers),
    };
    calls.push(call);
    return Promise.resolve(respond(call));
  };
  return { calls, fetcher };
}

function openaiResponsesOk(text: string): Response {
  return Response.json({
    id: "resp_gw",
    object: "response",
    model: "gpt-5.6-luna",
    status: "completed",
    output: [
      {
        type: "message",
        id: "msg_gw",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text, annotations: [] }],
      },
    ],
    usage: {
      input_tokens: 10,
      input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
      output_tokens: 5,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: 15,
    },
  });
}

function anthropicMessageOk(text: string): Response {
  return Response.json({
    id: "msg_gw_ant",
    type: "message",
    role: "assistant",
    model: "claude-sonnet-5",
    content: [{ type: "text", text }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5 },
  });
}

function googleGenerateOk(text: string): Response {
  return Response.json({
    candidates: [
      {
        content: { role: "model", parts: [{ text }] },
        finishReason: "STOP",
      },
    ],
    usageMetadata: {
      promptTokenCount: 8,
      candidatesTokenCount: 4,
      totalTokenCount: 12,
    },
  });
}

const GATEWAY: GatewayCredentials = {
  url: "http://llm-gateway.internal:8080///",
  apiKey: "gw-test-key",
  caller: "scout-worker",
};

describe("createLlmRuntime gateway routing", () => {
  test("routes OpenAI language and embedding calls through /openai/v1 with X-LLM-Caller", async () => {
    const { calls, fetcher } = captureFetcher((call) =>
      call.url.endsWith("/embeddings")
        ? Response.json({
            object: "list",
            data: [{ object: "embedding", index: 0, embedding: [0.1, 0.2] }],
            model: "text-embedding-3-small",
            usage: { prompt_tokens: 3, total_tokens: 3 },
          })
        : openaiResponsesOk("hello openai"),
    );

    const llm = createLlmRuntime({
      credentials: { gateway: GATEWAY },
      service: "gateway-test",
      appName: "Gateway Test",
      fetch: fetcher,
    });

    const textResult = await generateText({
      model: llm.languageModel("gpt-5.6-luna"),
      prompt: "hi",
      ...llm.callOptions({ workload: "test.gateway.openai" }),
    });
    expect(textResult.text).toBe("hello openai");

    const embedResult = await embed({
      model: llm.embeddingModel("text-embedding-3-small"),
      value: "hi",
      ...llm.callOptions({ workload: "test.gateway.embed" }),
    });
    expect(embedResult.embedding).toEqual([0.1, 0.2]);

    expect(calls[0]?.url).toBe(
      "http://llm-gateway.internal:8080/openai/v1/responses",
    );
    expect(calls[0]?.headers.get("authorization")).toBe("Bearer gw-test-key");
    expect(calls[0]?.headers.get("x-llm-caller")).toBe("scout-worker");

    expect(calls[1]?.url).toBe(
      "http://llm-gateway.internal:8080/openai/v1/embeddings",
    );
    expect(calls[1]?.headers.get("authorization")).toBe("Bearer gw-test-key");
    expect(calls[1]?.headers.get("x-llm-caller")).toBe("scout-worker");
  });

  test("sends X-LLM-Host when gateway.host is provided", async () => {
    const { calls, fetcher } = captureFetcher(() =>
      openaiResponsesOk("with host"),
    );
    const llm = createLlmRuntime({
      credentials: { gateway: { ...GATEWAY, host: "jerred-desktop" } },
      service: "gateway-test",
      appName: "Gateway Test",
      fetch: fetcher,
    });

    await generateText({
      model: llm.languageModel("gpt-5.6-luna"),
      prompt: "hi",
      ...llm.callOptions({ workload: "test.gateway.host" }),
    });

    expect(calls[0]?.headers.get("x-llm-caller")).toBe("scout-worker");
    expect(calls[0]?.headers.get("x-llm-host")).toBe("jerred-desktop");
  });

  test("omits X-LLM-Caller when gateway.caller is not provided", async () => {
    const { calls, fetcher } = captureFetcher(() =>
      openaiResponsesOk("no caller"),
    );
    const llm = createLlmRuntime({
      credentials: {
        gateway: {
          url: "http://llm-gateway.internal:8080",
          apiKey: "gw-test-key",
        },
      },
      service: "gateway-test",
      appName: "Gateway Test",
      fetch: fetcher,
    });

    await generateText({
      model: llm.languageModel("gpt-5.6-luna"),
      prompt: "hi",
      ...llm.callOptions({ workload: "test.gateway.no-caller" }),
    });

    expect(calls[0]?.headers.has("x-llm-caller")).toBe(false);
    expect(calls[0]?.headers.has("x-llm-host")).toBe(false);
  });

  test("routes Anthropic through /anthropic/v1 and bypasses OAuth federation", async () => {
    const previous = Bun.env["ANTHROPIC_API_KEY"];
    Bun.env["ANTHROPIC_API_KEY"] = "sk-ant-leftover";
    try {
      const { calls, fetcher } = captureFetcher(() =>
        anthropicMessageOk("hello anthropic"),
      );
      const llm = createLlmRuntime({
        credentials: {
          gateway: GATEWAY,
          anthropic: {
            kind: "federation",
            identityTokenFile: "/nonexistent/token",
            federationRuleId: "fdrl_x",
            organizationId: "org",
            serviceAccountId: "svac_x",
          },
        },
        service: "gateway-test",
        appName: "Gateway Test",
        fetch: fetcher,
      });

      const result = await generateText({
        model: llm.languageModel("claude-sonnet-5"),
        prompt: "hi",
        ...llm.callOptions({ workload: "test.gateway.anthropic" }),
      });

      expect(result.text).toBe("hello anthropic");
      expect(calls).toHaveLength(1);
      expect(calls[0]?.url).toBe(
        "http://llm-gateway.internal:8080/anthropic/v1/messages",
      );
      expect(calls[0]?.headers.get("x-api-key")).toBe("gw-test-key");
      expect(calls[0]?.headers.get("x-llm-caller")).toBe("scout-worker");
    } finally {
      if (previous === undefined) delete Bun.env["ANTHROPIC_API_KEY"];
      else Bun.env["ANTHROPIC_API_KEY"] = previous;
    }
  });

  test("routes Google Generative AI calls through /google/v1beta with X-LLM-Caller", async () => {
    const { calls, fetcher } = captureFetcher(() =>
      googleGenerateOk("hello google"),
    );
    const llm = createLlmRuntime({
      credentials: { gateway: GATEWAY },
      service: "gateway-test",
      appName: "Gateway Test",
      fetch: fetcher,
    });

    const result = await generateText({
      model: llm.languageModel("gemini-3.8-flash"),
      prompt: "hi",
      ...llm.callOptions({ workload: "test.gateway.google" }),
    });

    expect(result.text).toBe("hello google");
    expect(calls[0]?.url).toBe(
      "http://llm-gateway.internal:8080/google/v1beta/models/gemini-3.8-flash:generateContent",
    );
    expect(calls[0]?.headers.get("x-goog-api-key")).toBe("gw-test-key");
    expect(calls[0]?.headers.get("x-llm-caller")).toBe("scout-worker");
  });

  test("routes OpenAI Decisions API calls through /openai/v1/decisions with X-LLM-Caller", async () => {
    const { calls, fetcher } = captureFetcher(() =>
      Response.json({
        model: "gpt-6-luna",
        answers: [{ type: "predicate", name: "ok", probability: 0.9 }],
        usage: {
          input_tokens: 100,
          output_tokens: 10,
          total_tokens: 110,
        },
      }),
    );

    const llm = createLlmRuntime({
      credentials: { gateway: GATEWAY },
      service: "gateway-test",
      appName: "Gateway Test",
      fetch: fetcher,
    });

    const decision = await llm.decide({
      model: "gpt-6-luna",
      workload: "test.gateway.decision",
      input: "check this",
      questions: [{ type: "predicate", name: "ok", instructions: "Is it ok?" }],
    });

    expect(decision.answerByName("ok")).toEqual({
      type: "predicate",
      name: "ok",
      probability: 0.9,
    });
    expect(calls[0]?.url).toBe(
      "http://llm-gateway.internal:8080/openai/v1/decisions",
    );
    expect(calls[0]?.headers.get("authorization")).toBe("Bearer gw-test-key");
    expect(calls[0]?.headers.get("x-llm-caller")).toBe("scout-worker");
  });
});

describe("specialized transports gateway routing", () => {
  test("routes audio transcription through /openai/v1/audio/transcriptions with X-LLM-Caller", async () => {
    const { calls, fetcher } = captureFetcher(() =>
      Response.json({ text: "transcribed via gateway" }),
    );
    const transcribe = createAudioTranscription({
      credentials: { gateway: GATEWAY },
      fetcher,
    });

    const result = await transcribe({
      audioBytes: new Uint8Array([1, 2, 3]),
      audioMimeType: "audio/mp4",
      filename: "clip.m4a",
    });

    expect(result).toEqual({ text: "transcribed via gateway" });
    expect(calls[0]?.url).toBe(
      "http://llm-gateway.internal:8080/openai/v1/audio/transcriptions",
    );
    expect(calls[0]?.headers.get("authorization")).toBe("Bearer gw-test-key");
    expect(calls[0]?.headers.get("x-llm-caller")).toBe("scout-worker");

    expect(() =>
      createAudioTranscription({
        credentials: { gateway: { url: "  ", apiKey: "gw-test-key" } },
      }),
    ).toThrow(AudioTranscriptionError);
  });

  test("routes text moderation through /openai/v1/moderations with X-LLM-Caller", async () => {
    const scores = {
      hate: 0,
      "hate/threatening": 0,
      harassment: 0.1,
      "harassment/threatening": 0,
    };
    const { calls, fetcher } = captureFetcher(() =>
      Response.json({
        model: "omni-moderation-latest",
        results: [{ category_scores: scores }],
      }),
    );
    const classify = createTextModeration({
      credentials: { gateway: GATEWAY },
      fetcher: (url, init) => fetcher(url, init),
    });

    const result = await classify("hello world");
    expect(result).toEqual({ model: "omni-moderation-latest", scores });
    expect(calls[0]?.url).toBe(
      "http://llm-gateway.internal:8080/openai/v1/moderations",
    );
    expect(calls[0]?.headers.get("authorization")).toBe("Bearer gw-test-key");
    expect(calls[0]?.headers.get("x-llm-caller")).toBe("scout-worker");

    expect(() =>
      createTextModeration({
        credentials: {
          gateway: { url: "http://gw:8080", apiKey: "   " },
        },
      }),
    ).toThrow(TextModerationError);
  });

  test("routes Anthropic batches through /anthropic/v1/messages/batches with X-LLM-Caller and bypasses federation", async () => {
    const { calls, fetcher } = captureFetcher((call) => {
      if (call.url.endsWith("/results")) {
        return Response.json({
          custom_id: "unit-1",
          result: {
            type: "succeeded",
            message: {
              content: [{ type: "text", text: "ok" }],
              stop_reason: "end_turn",
              usage: { input_tokens: 100, output_tokens: 20 },
            },
          },
        });
      }
      return Response.json({
        id: "batch_gw",
        processing_status: call.url.endsWith("/batch_gw")
          ? "ended"
          : "in_progress",
      });
    });

    const providerCredentials: ProviderCredentials = {
      gateway: GATEWAY,
      anthropic: {
        kind: "federation",
        identityTokenFile: "/nonexistent/token",
        federationRuleId: "fdrl_x",
        organizationId: "org",
        serviceAccountId: "svac_x",
      },
    };
    const client = createAnthropicBatchClient({
      credentials: providerCredentials,
      fetch: fetcher,
      sleep: () => Promise.resolve(),
    });

    const outcomes = await client.run([
      {
        customId: "unit-1",
        model: "claude-haiku-5-5",
        messages: [{ role: "user", content: "hello" }],
        maxTokens: 128,
      },
    ]);

    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]).toMatchObject({
      customId: "unit-1",
      status: "succeeded",
      text: "ok",
    });
    expect(calls.map((call) => call.url)).toEqual([
      "http://llm-gateway.internal:8080/anthropic/v1/messages/batches",
      "http://llm-gateway.internal:8080/anthropic/v1/messages/batches/batch_gw",
      "http://llm-gateway.internal:8080/anthropic/v1/messages/batches/batch_gw/results",
    ]);
    for (const call of calls) {
      expect(call.headers.get("x-api-key")).toBe("gw-test-key");
      expect(call.headers.get("x-llm-caller")).toBe("scout-worker");
      expect(call.headers.get("anthropic-version")).toBe("2023-06-01");
    }
  });

  test("accepts top-level gateway option on createAnthropicBatchClient", async () => {
    const { calls, fetcher } = captureFetcher(() =>
      Response.json({ id: "batch_top", processing_status: "in_progress" }),
    );
    const client = createAnthropicBatchClient({
      gateway: {
        url: "http://llm-gateway.internal:8080",
        apiKey: "gw-test-key",
      },
      fetch: fetcher,
    });

    expect(
      await client.submit([
        {
          customId: "unit-1",
          model: "claude-haiku-5-5",
          messages: [{ role: "user", content: "hello" }],
          maxTokens: 128,
        },
      ]),
    ).toBe("batch_top");
    expect(calls[0]?.url).toBe(
      "http://llm-gateway.internal:8080/anthropic/v1/messages/batches",
    );
    expect(calls[0]?.headers.get("x-api-key")).toBe("gw-test-key");
    expect(calls[0]?.headers.has("x-llm-caller")).toBe(false);
  });
});
