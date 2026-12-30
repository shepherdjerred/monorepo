import { IrisUiStreamExtractor } from "@shepherdjerred/iris-ui/stream-extractor";
import { describe, expect, test } from "vitest";
import {
  formatProviderToolPreview,
  summarizeProviderToolInput,
} from "#src/brain/provider-tool-format.ts";
import {
  consumeAssistantStream,
  normalizeSourceUrl,
} from "#src/brain/runner-helpers.ts";
import { extractMultiStepUsageSummary } from "#src/brain/turn-step.ts";
import { createFixtureStore, useTempDirFactory } from "#src/test-helpers.ts";

const makeTempDir = useTempDirFactory("iris-stream-test-");

async function* asAsyncStream<T>(items: readonly T[]): AsyncIterable<T> {
  for (const item of items) {
    yield item;
  }
}

async function createHomeStreamFixture(
  prefix: string,
  streamId: string,
  messageId: string,
) {
  const { store } = await createFixtureStore(await makeTempDir(prefix));

  const now = new Date().toISOString();
  await store.appendEvent({
    seq: store.nextSeq("home"),
    eventId: `evt-create-${messageId}`,
    sessionId: "home",
    streamId,
    timestamp: now,
    type: "message_created",
    message: {
      id: messageId,
      localKey: messageId,
      sessionId: "home",
      parentMessageId: null,
      role: "assistant",
      source: "web",
      status: "streaming",
      createdAt: now,
      updatedAt: now,
      seq: 1,
      parts: [],
    },
  });

  const extractor = new IrisUiStreamExtractor();
  return {
    store,
    run: {
      streamId,
      messageId,
      producedMessageIds: [messageId],
      controller: new AbortController(),
      steeringQueue: [],
    },
    getExtractor: () => extractor,
  };
}

describe("runner-helpers stream cleanup", () => {
  test("normalizes tracking params, hashes, and trailing slashes on source URLs", () => {
    expect(
      normalizeSourceUrl(
        "https://clinic.example.com/appointments/?utm_source=openai&utm_medium=web#hours",
      ),
    ).toBe("https://clinic.example.com/appointments");
  });

  test("omits empty reasoning blocks and deduplicates normalized sources", async () => {
    const { store, run, getExtractor } = await createHomeStreamFixture(
      "iris-stream-test-",
      "run-1",
      "msg-a1",
    );
    await consumeAssistantStream({
      store,
      sessionId: "home",
      run,
      getExtractor,
      stream: asAsyncStream([
        {
          type: "tool-call",
          toolCallId: "ws-open-1",
          toolName: "web_search",
          providerExecuted: true,
          input: { query: "example clinic hours" },
        },
        { type: "reasoning-start", id: "r-empty" },
        { type: "reasoning-delta", id: "r-empty", text: "   " },
        { type: "reasoning-end", id: "r-empty" },
        { type: "reasoning-delta", id: "r-real", text: "**Checked hours**" },
        { type: "reasoning-end", id: "r-real" },
        {
          type: "source",
          sourceType: "url",
          url: "https://clinic.example.com/hours/?utm_source=openai",
        },
        {
          type: "source",
          sourceType: "url",
          url: "https://clinic.example.com/hours#top",
        },
        { type: "text-delta", text: "Open Monday at 8am." },
      ]),
    });

    const state = await store.loadSessionState("home");
    const msg = state.messages.find((m) => m.id === run.messageId);
    const reasoningParts =
      msg?.parts.filter((p) => p.type === "reasoning") ?? [];
    const sourceParts = msg?.parts.filter((p) => p.type === "source_url") ?? [];
    const toolPart = msg?.parts.find((p) => p.type === "tool");

    expect(reasoningParts).toHaveLength(1);
    expect(reasoningParts[0]?.text).toBe("**Checked hours**");
    expect(sourceParts).toHaveLength(1);
    expect(sourceParts[0]?.url).toBe("https://clinic.example.com/hours");
    expect(toolPart?.type === "tool" ? toolPart.state : null).toBe(
      "output_available",
    );

    store.close();
  });
});

describe("provider search normalization", () => {
  test("normalizes Gemini server:GOOGLE_SEARCH_WEB summaries across query/q/queries inputs", () => {
    expect(
      summarizeProviderToolInput("server:GOOGLE_SEARCH_WEB", {}).summary,
    ).toBe("Web search");
    expect(
      summarizeProviderToolInput("server:GOOGLE_SEARCH_WEB", {
        query: "example clinic hours",
      }).summary,
    ).toBe("Web search: example clinic hours");
    expect(
      summarizeProviderToolInput("server:GOOGLE_SEARCH_WEB", {
        q: "stronglifts 5x5 deload",
      }).summary,
    ).toBe("Web search: stronglifts 5x5 deload");
    expect(
      summarizeProviderToolInput("server:GOOGLE_SEARCH_WEB", {
        queries: ["weather forecast tomorrow", "weekly rain forecast"],
      }).summary,
    ).toBe("Web search: weather forecast tomorrow");
  });

  test("strips Gemini search_suggestions and renderedContent CSS noise from tool previews", () => {
    const withSources = formatProviderToolPreview("server:GOOGLE_SEARCH_WEB", {
      search_suggestions:
        "<style>.container{display:flex;color:#222}</style><div class='container'>chip</div>",
      web_search_queries: ["stronglifts 5x5 deload"],
      grounding_chunks: [
        {
          web: {
            title: "StrongLifts 5x5 Guide",
            uri: "https://stronglifts.com/5x5/",
          },
        },
      ],
    });
    expect(withSources).not.toContain("<style>");
    expect(withSources).not.toContain(".container");
    expect(withSources).not.toContain("search_suggestions");
    expect(withSources).toContain("Queries: stronglifts 5x5 deload");
    expect(withSources).toContain(
      "- StrongLifts 5x5 Guide (https://stronglifts.com/5x5/)",
    );

    const camelEntryPoint = formatProviderToolPreview(
      "server:GOOGLE_SEARCH_WEB",
      {
        searchEntryPoint: {
          renderedContent: "<style>.chip{background:#fff}</style><div>x</div>",
        },
        webSearchQueries: ["weather forecast"],
        results: [
          { title: "Example Weather", url: "https://example.com/forecast" },
        ],
      },
    );
    expect(camelEntryPoint).not.toContain("<style>");
    expect(camelEntryPoint).not.toContain("renderedContent");
    expect(camelEntryPoint).toContain("Queries: weather forecast");
    expect(camelEntryPoint).toContain(
      "- Example Weather (https://example.com/forecast)",
    );

    const noiseOnly = formatProviderToolPreview("server:GOOGLE_SEARCH_WEB", {
      search_suggestions: "<style>.container{}</style><div></div>",
    });
    expect(noiseOnly).toBe("Search completed.");
  });

  test("streams Gemini server:GOOGLE_SEARCH_WEB calls cleanly without leaking search_suggestions CSS", async () => {
    const { store, run, getExtractor } = await createHomeStreamFixture(
      "iris-gemini-test-",
      "run-g1",
      "msg-g1",
    );
    await consumeAssistantStream({
      store,
      sessionId: "home",
      run,
      getExtractor,
      stream: asAsyncStream([
        {
          type: "tool-call",
          toolCallId: "gem-1",
          toolName: "server:GOOGLE_SEARCH_WEB",
          providerExecuted: true,
          input: { queries: ["example clinic"] },
        },
        {
          type: "tool-result",
          toolCallId: "gem-1",
          providerExecuted: true,
          output: {
            search_suggestions: "<style>.container{color:red}</style>",
            web_search_queries: ["example clinic"],
            grounding_chunks: [
              {
                web: {
                  title: "Example Clinic",
                  uri: "https://clinic.example.com",
                },
              },
            ],
          },
        },
        { type: "text-delta", text: "Found Example Clinic." },
      ]),
    });

    const state = await store.loadSessionState("home");
    const msg = state.messages.find((m) => m.id === run.messageId);
    const toolPart = msg?.parts.find((p) => p.type === "tool");
    expect(toolPart?.type).toBe("tool");
    if (toolPart?.type === "tool") {
      expect(toolPart.summary).toBe("Web search: example clinic");
      expect(toolPart.preview).not.toContain("<style>");
      expect(toolPart.preview).toContain("Queries: example clinic");
      expect(toolPart.preview).toContain(
        "- Example Clinic (https://clinic.example.com)",
      );
    }

    const usage = extractMultiStepUsageSummary(
      "gemini-2.5-pro",
      [
        {
          usage: { inputTokens: 100, outputTokens: 20 },
          toolCalls: [
            { toolName: "server:GOOGLE_SEARCH_WEB", providerExecuted: true },
          ],
        },
      ],
      {},
    );
    expect(usage.totalWebSearchRequests).toBe(1);

    store.close();
  });
});
