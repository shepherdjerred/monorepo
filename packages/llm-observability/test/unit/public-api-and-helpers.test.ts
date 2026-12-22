import { context, SpanKind, SpanStatusCode } from "@opentelemetry/api";
import {
  BasicTracerProvider,
  type ReadableSpan,
  type Span,
  type SpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { describe, expect, test } from "vitest";
import {
  AGENT_KEY_ATTRIBUTE,
  BODY_ATTR_KEYS,
  GEN_AI_CONVERSATION_ID_ATTRIBUTE,
  LlmRedactionSpanProcessor,
  activeAgentKey,
  activeAgentKeyAttributes,
  activeLlmSubjectAttributes,
  addCodexUsage,
  agentKeyAttributes,
  attachCodexTrace,
  buildRedactionSpanProcessor,
  createAgentTraceLinkRecorder,
  createCodexJsonlParser,
  pumpCodexStdout,
  readArchiveObject,
  redactSecrets,
  serializeBodyAttribute,
  setAgentKey,
  setLlmResponseAttributes,
  traceClaudeAgent,
  withAgentKey,
  withLlmSpan,
} from "#src/index.ts";
import {
  activeAgentKey as subjectActiveAgentKey,
  activeAgentKeyAttributes as subjectActiveAgentKeyAttributes,
  agentKeyAttributes as subjectAgentKeyAttributes,
  setAgentKey as subjectSetAgentKey,
  withAgentKey as subjectWithAgentKey,
} from "#src/subject.ts";
import { exporter } from "./otel-test-provider.ts";

const noopWarn = () => {
  // no-op logger for unit test
};

describe("llm-observability span helpers", () => {
  test("covers span helpers, response attributes, error lifecycle, and index wrappers", async () => {
    exporter.reset();
    const recorded: string[] = [];
    const agentKey = "codex:00000000-0000-4000-8000-000000000001" as const;

    const value = await withLlmSpan(
      {
        service: "test-svc",
        callSite: "unit-test",
        system: "openai",
        agentKey,
        onTraceRecorded: (event) => {
          recorded.push(event.traceId);
        },
      },
      {
        model: "gpt-5.4-nano",
        maxTokens: 64,
        temperature: 0.2,
        topP: 0.9,
        stopSequences: ["END"],
      },
      async (span) => {
        setLlmResponseAttributes(span, {
          model: "gpt-5.4-nano-2026-03-17",
          id: "resp_123",
          finishReasons: ["stop"],
          inputTokens: 10,
          outputTokens: 5,
          cacheReadInputTokens: 2,
          cacheCreationInputTokens: 1,
        });
        span.setAttribute(
          "gen_ai.input.messages",
          serializeBodyAttribute([{ role: "user", content: "hi" }]),
        );
        return "ok";
      },
    );
    expect(value).toBe("ok");
    expect(recorded).toHaveLength(1);

    await expect(
      withLlmSpan(
        { service: "test-svc", callSite: "err-test", system: "openai" },
        {
          model: "gpt-5.4-nano",
          maxTokens: undefined,
          temperature: undefined,
          topP: undefined,
          stopSequences: undefined,
        },
        async () => {
          throw new Error("boom");
        },
        "text_completion",
      ),
    ).rejects.toThrow("boom");

    const spans = exporter.getFinishedSpans();
    expect(spans).toHaveLength(2);
    expect(spans[0]?.attributes["gen_ai.request.max_tokens"]).toBe(64);
    expect(spans[0]?.attributes["gen_ai.response.id"]).toBe("resp_123");
    expect(spans[1]?.status.code).toBe(SpanStatusCode.ERROR);
  });
});

describe("llm-observability public API wrappers", () => {
  test("covers subject agent-key helpers and index re-exports", async () => {
    const key = "claude-code:00000000-0000-4000-8000-000000000002" as const;
    expect(AGENT_KEY_ATTRIBUTE).toBe("agent.key");
    expect(GEN_AI_CONVERSATION_ID_ATTRIBUTE).toBe("gen_ai.conversation.id");
    expect(BODY_ATTR_KEYS).toContain("gen_ai.input.messages");
    expect(
      redactSecrets("Bearer sk-ant-api03-secretvalue1234567890"),
    ).not.toContain("secretvalue1234567890");

    expect(agentKeyAttributes(key)[AGENT_KEY_ATTRIBUTE]).toBe(key);
    expect(subjectAgentKeyAttributes(key)[AGENT_KEY_ATTRIBUTE]).toBe(key);
    expect(activeAgentKey()).toBeUndefined();
    expect(activeAgentKeyAttributes()).toEqual({});
    expect(activeLlmSubjectAttributes()).toEqual({});
    expect(subjectActiveAgentKey()).toBeUndefined();
    expect(subjectActiveAgentKeyAttributes()).toEqual({});

    const ctx = setAgentKey(context.active(), key);
    context.with(ctx, () => {
      expect(activeAgentKey()).toBe(key);
      expect(activeAgentKeyAttributes()[AGENT_KEY_ATTRIBUTE]).toBe(key);
    });
    const ctx2 = subjectSetAgentKey(context.active(), key);
    context.with(ctx2, () => {
      expect(subjectActiveAgentKey()).toBe(key);
      expect(subjectActiveAgentKeyAttributes()[AGENT_KEY_ATTRIBUTE]).toBe(key);
    });

    expect(withAgentKey(key, () => activeAgentKey())).toBe(key);
    expect(subjectWithAgentKey(key, () => subjectActiveAgentKey())).toBe(key);

    const recorder = createAgentTraceLinkRecorder({});
    expect(typeof recorder).toBe("function");

    const parser = createCodexJsonlParser({ warn: noopWarn });
    parser.push('{"type":"thread.started","thread_id":"t0"}\n');
    expect(
      addCodexUsage(
        {
          inputTokens: 1,
          cachedInputTokens: 0,
          cacheWriteInputTokens: 0,
          outputTokens: 2,
          reasoningOutputTokens: 0,
        },
        {
          inputTokens: 3,
          cachedInputTokens: 1,
          cacheWriteInputTokens: 0,
          outputTokens: 4,
          reasoningOutputTokens: 0,
        },
      ),
    ).toEqual({
      inputTokens: 4,
      cachedInputTokens: 1,
      cacheWriteInputTokens: 0,
      outputTokens: 6,
      reasoningOutputTokens: 0,
    });

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            '{"type":"thread.started","thread_id":"t1"}\n',
          ),
        );
        controller.close();
      },
    });
    const events: string[] = [];
    const streamParser = createCodexJsonlParser({ warn: noopWarn });
    const unsub = streamParser.subscribe((event) => {
      events.push(event.kind);
    });
    await pumpCodexStdout(stream, streamParser);
    await pumpCodexStdout(null, streamParser);
    unsub();
    expect(events).toEqual(["other"]);

    const codex = attachCodexTrace(streamParser, {
      service: "test",
      callSite: "codex",
      model: "gpt-5.4-nano",
      initialPrompt: "hi",
    });
    codex.end("success");

    const claudeEvents: unknown[] = [];
    for await (const msg of traceClaudeAgent(
      {
        service: "test",
        callSite: "claude",
        request: {
          model: "claude-haiku-4-5",
          prompt: "hi",
          options: undefined,
        },
      },
      async function* () {
        yield { type: "result", subtype: "success", result: "ok" };
      },
      (item) => item,
    )) {
      claudeEvents.push(msg);
    }
    expect(claudeEvents).toHaveLength(1);

    await expect(
      readArchiveObject(
        {
          endpoint: "http://127.0.0.1:1",
          region: "us-east-1",
          forcePathStyle: true,
          bucket: "b",
          prefix: "p",
          accessKeyId: "a",
          secretAccessKey: "s",
        },
        "missing.json.gz",
      ),
    ).rejects.toThrow();
  });
});

describe("LlmRedactionSpanProcessor lifecycle", () => {
  test("forwards onStart, array body attributes, parentSpanContext, forceFlush, and shutdown", async () => {
    const started: Span[] = [];
    const ended: ReadableSpan[] = [];
    let flushed = 0;
    let shutDown = 0;

    const inner: SpanProcessor = {
      onStart: (span) => {
        started.push(span);
      },
      onEnd: (span) => {
        ended.push(span);
      },
      forceFlush: async () => {
        flushed += 1;
      },
      shutdown: async () => {
        shutDown += 1;
      },
    };

    const processor = buildRedactionSpanProcessor(inner);
    expect(new LlmRedactionSpanProcessor(inner)).toBeInstanceOf(
      LlmRedactionSpanProcessor,
    );

    const provider = new BasicTracerProvider({ spanProcessors: [processor] });
    const startedSpan = provider.getTracer("t").startSpan("s");
    startedSpan.end();
    expect(started).toHaveLength(1);
    await provider.shutdown();

    const baseReadable: ReadableSpan = {
      name: "gen_ai.chat",
      kind: SpanKind.CLIENT,
      spanContext: () => ({
        traceId: "1".repeat(32),
        spanId: "2".repeat(16),
        traceFlags: 1,
      }),
      parentSpanContext: {
        traceId: "1".repeat(32),
        spanId: "3".repeat(16),
        traceFlags: 1,
      },
      startTime: [1, 0],
      endTime: [2, 0],
      status: { code: SpanStatusCode.OK },
      attributes: {
        "ai.values": [
          "Authorization: Bearer sk-proj-supersecretkeyvalue1234567890",
        ],
        "llm.service": "test",
      },
      links: [],
      events: [],
      duration: [1, 0],
      ended: true,
      resource: {
        attributes: {},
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

    ended.length = 0;
    processor.onEnd(baseReadable);
    expect(ended).toHaveLength(1);
    expect(ended[0]?.parentSpanContext?.spanId).toBe("3".repeat(16));
    expect(JSON.stringify(ended[0]?.attributes["ai.values"])).not.toContain(
      "supersecretkeyvalue1234567890",
    );

    await processor.forceFlush();
    await processor.shutdown();
    expect(flushed).toBeGreaterThanOrEqual(1);
    expect(shutDown).toBeGreaterThanOrEqual(1);
  });
});
