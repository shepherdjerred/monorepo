import { describe, expect, test } from "vitest";
import { SpanKind, SpanStatusCode, type Attributes } from "@opentelemetry/api";
import type {
  ReadableSpan,
  SpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import {
  buildRedactionSpanProcessor,
  LlmRedactionSpanProcessor,
} from "@shepherdjerred/llm-observability";

function fakeSpan(attributes: Attributes): ReadableSpan {
  return {
    name: "gen_ai.chat",
    kind: SpanKind.CLIENT,
    spanContext: () => ({
      traceId: "11111111111111111111111111111111",
      spanId: "2222222222222222",
      traceFlags: 1,
    }),
    startTime: [1, 0],
    endTime: [2, 0],
    status: { code: SpanStatusCode.OK },
    attributes,
    links: [],
    events: [],
    duration: [1, 0],
    ended: true,
    resource: {
      attributes: { "service.name": "temporal" },
      asyncAttributesPending: false,
      merge: () => {
        throw new Error("unused");
      },
      getRawAttributes: () => [],
    },
    instrumentationScope: { name: "test" },
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
}

function makeCollector(): {
  exported: ReadableSpan[];
  processor: SpanProcessor;
} {
  const exported: ReadableSpan[] = [];
  const started: unknown[] = [];
  const processor: SpanProcessor = {
    onStart: (span) => {
      started.push(span);
    },
    onEnd: (span) => {
      exported.push(span);
    },
    forceFlush: () => Promise.resolve(),
    shutdown: () => Promise.resolve(),
  };
  return { exported, processor };
}

describe("LlmRedactionSpanProcessor", () => {
  test("redacts bearer tokens and API keys in LLM body attributes before export", () => {
    const { exported, processor: inner } = makeCollector();
    const processor = buildRedactionSpanProcessor(inner);
    const bearer = "Bearer test-bearer-token-aaaa";
    const apiKey = "test-api-key-aaaa";
    processor.onEnd(
      fakeSpan({
        "gen_ai.input.messages": JSON.stringify([
          {
            role: "user",
            content: `Auth: ${bearer}`,
            api_key: apiKey,
          },
        ]),
        "gen_ai.tool.stdout": `curl -H "Authorization: ${bearer}"`,
        "gen_ai.request.model": "gpt-6-luna",
      }),
    );

    expect(exported).toHaveLength(1);
    const out = exported[0];
    expect(out).toBeDefined();
    const inputMessages = String(out?.attributes["gen_ai.input.messages"]);
    const toolStdout = String(out?.attributes["gen_ai.tool.stdout"]);
    expect(inputMessages).not.toContain("test-bearer-token-aaaa");
    expect(inputMessages).not.toContain(apiKey);
    expect(toolStdout).not.toContain("test-bearer-token-aaaa");
    expect(out?.attributes["gen_ai.request.model"]).toBe("gpt-6-luna");
  });

  test("passes spans without LLM body attributes through unchanged", () => {
    const { exported, processor: inner } = makeCollector();
    const processor = new LlmRedactionSpanProcessor(inner);
    const span = fakeSpan({ "http.method": "GET" });
    processor.onEnd(span);

    expect(exported).toHaveLength(1);
    expect(exported[0]).toBe(span);
  });
});
