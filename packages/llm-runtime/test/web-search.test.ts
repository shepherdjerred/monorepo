import { generateText } from "ai";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import { createLlmRuntime } from "@shepherdjerred/llm-runtime";
import {
  urlContextTool,
  webFetchTool,
  webSearchTool,
} from "@shepherdjerred/llm-runtime/web-search";

type Fetcher = (
  input: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1],
) => Promise<Response>;

function requestBody(init: RequestInit | undefined): unknown {
  if (typeof init?.body !== "string") {
    throw new TypeError("expected a JSON request body");
  }
  return JSON.parse(init.body);
}

function openaiResponse(): Response {
  return Response.json({
    id: "resp_test",
    object: "response",
    model: "gpt-5.6-luna",
    status: "completed",
    output: [
      {
        type: "message",
        id: "msg_test",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: "ok", annotations: [] }],
      },
    ],
    usage: {
      input_tokens: 10,
      input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
      output_tokens: 2,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: 12,
    },
  });
}

function anthropicResponse(): Response {
  return Response.json({
    id: "msg_ant_1",
    type: "message",
    role: "assistant",
    model: "claude-sonnet-5",
    content: [{ type: "text", text: "ok" }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: {
      input_tokens: 10,
      output_tokens: 2,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    },
  });
}

function googleResponse(): Response {
  return Response.json({
    candidates: [
      {
        content: { role: "model", parts: [{ text: "ok" }] },
        finishReason: "STOP",
      },
    ],
    usageMetadata: {
      promptTokenCount: 10,
      candidatesTokenCount: 2,
      totalTokenCount: 12,
    },
  });
}

function createTestRuntime(fetcher: Fetcher) {
  return createLlmRuntime({
    credentials: {
      openai: { apiKey: "sk-test" },
      anthropic: { kind: "apiKey", apiKey: "sk-ant-test" },
      google: { apiKey: "test-gemini-key" },
    },
    service: "web-search-test",
    appName: "Web Search Test",
    fetch: fetcher,
  });
}

describe("webSearchTool, webFetchTool, and urlContextTool", () => {
  test("passes userLocation to OpenAI web_search when provided and stays backwards compatible with 3-arg calls", async () => {
    const bodies: unknown[] = [];
    const llm = createTestRuntime((_input, init) => {
      bodies.push(requestBody(init));
      return Promise.resolve(openaiResponse());
    });

    await generateText({
      model: llm.languageModel("gpt-5.6-luna", ["tools"]),
      prompt: "weather",
      tools: {
        web_search: webSearchTool(llm, "gpt-5.6-luna", 5),
      },
      ...llm.callOptions({
        workload: "test.search.default",
        model: "gpt-5.6-luna",
      }),
    });

    await generateText({
      model: llm.languageModel("gpt-5.6-luna", ["tools"]),
      prompt: "weather",
      tools: {
        web_search: webSearchTool(llm, "gpt-5.6-luna", 5, {
          userLocation: {
            type: "approximate",
            country: "US",
            timezone: "America/Los_Angeles",
          },
        }),
      },
      ...llm.callOptions({
        workload: "test.search.located",
        model: "gpt-5.6-luna",
      }),
    });

    const ToolsBodySchema = z
      .object({
        tools: z.array(
          z
            .object({
              type: z.string(),
              user_location: z.unknown().optional(),
            })
            .loose(),
        ),
      })
      .loose();

    const first = ToolsBodySchema.parse(bodies[0]);
    expect(first.tools[0]?.type).toBe("web_search");
    expect(first.tools[0]?.user_location).toBeUndefined();

    const second = ToolsBodySchema.parse(bodies[1]);
    expect(second.tools[0]?.type).toBe("web_search");
    expect(second.tools[0]?.user_location).toEqual({
      type: "approximate",
      country: "US",
      timezone: "America/Los_Angeles",
    });
  });

  test("webFetchTool returns Anthropic's web_fetch_20260318 tool and undefined for other providers", async () => {
    let body: unknown;
    const llm = createTestRuntime((_input, init) => {
      body = requestBody(init);
      return Promise.resolve(anthropicResponse());
    });

    expect(webFetchTool(llm, "gpt-5.6-luna")).toBeUndefined();
    expect(webFetchTool(llm, "gemini-3.8-flash")).toBeUndefined();

    const fetchTool = webFetchTool(llm, "claude-sonnet-5", 3);
    expect(fetchTool).toBeDefined();
    if (fetchTool === undefined)
      throw new Error("expected Anthropic webFetch tool");

    await generateText({
      model: llm.languageModel("claude-sonnet-5", ["tools"]),
      prompt: "read example.com",
      tools: { web_fetch: fetchTool },
      ...llm.callOptions({
        workload: "test.webfetch",
        model: "claude-sonnet-5",
      }),
    });

    const parsed = z
      .object({
        tools: z.array(
          z
            .object({
              type: z.string(),
              name: z.string(),
              max_uses: z.number().optional(),
            })
            .loose(),
        ),
      })
      .loose()
      .parse(body);

    expect(parsed.tools[0]).toMatchObject({
      type: "web_fetch_20260318",
      name: "web_fetch",
      max_uses: 3,
    });
  });

  test("urlContextTool returns Google's url_context tool and undefined for other providers", async () => {
    let body: unknown;
    const llm = createTestRuntime((_input, init) => {
      body = requestBody(init);
      return Promise.resolve(googleResponse());
    });

    expect(urlContextTool(llm, "gpt-5.6-luna")).toBeUndefined();
    expect(urlContextTool(llm, "claude-sonnet-5")).toBeUndefined();

    const tool = urlContextTool(llm, "gemini-3.8-flash");
    expect(tool).toBeDefined();
    if (tool === undefined) throw new Error("expected Google urlContext tool");

    await generateText({
      model: llm.languageModel("gemini-3.8-flash", ["tools"]),
      prompt: "inspect https://example.com",
      tools: { url_context: tool },
      ...llm.callOptions({
        workload: "test.urlcontext",
        model: "gemini-3.8-flash",
      }),
    });

    const parsed = z
      .object({
        tools: z.array(z.record(z.string(), z.unknown())),
      })
      .loose()
      .parse(body);

    expect(parsed.tools.some((entry) => "urlContext" in entry)).toBe(true);
  });
});
