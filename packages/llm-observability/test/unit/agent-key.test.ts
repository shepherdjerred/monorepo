import {
  createRecordedRegistryFetch,
  flushMicrotasks,
} from "@shepherdjerred/agent-identity/testing";
import { describe, expect, test } from "vitest";
import { RepositoryOpenTelemetry } from "#src/ai-sdk-telemetry.ts";
import {
  createAgentTraceLinkRecorder,
  type RecordedTraceEvent,
} from "#src/agent-trace-links.ts";
import { traceClaudeAgent } from "#src/claude-agent-wrapper.ts";
import { createCodexJsonlParser } from "#src/codex-jsonl.ts";
import { attachCodexTrace } from "#src/codex-trace.ts";
import { withLlmSpan } from "#src/span-helpers.ts";
import {
  AGENT_KEY_ATTRIBUTE,
  GEN_AI_CONVERSATION_ID_ATTRIBUTE,
  withAgentKey,
  withLlmSubjectSpan,
} from "#src/subject.ts";
import { exporter } from "./otel-test-provider.ts";

async function* fakeClaudeStream() {
  yield { type: "system", subtype: "init", model: "claude-opus-4-6" };
  yield {
    type: "result",
    subtype: "success",
    is_error: false,
    usage: { input_tokens: 10, output_tokens: 5 },
  };
}

describe("agentKey span attribution (withLlmSpan & AI SDK)", () => {
  test("rejects malformed agent keys", () => {
    expect(() => withAgentKey("not-a-valid-key", () => "ok")).toThrow();
  });

  test("stamps agent.key and gen_ai.conversation.id via withAgentKey on withLlmSpan and emits trace link", async () => {
    exporter.reset();
    const { requests, fetch: fetchMock } = createRecordedRegistryFetch();
    const onTraceRecorded = createAgentTraceLinkRecorder({
      baseUrl: "https://agents.example.test",
      token: "llm-token",
      fetch: fetchMock,
    });

    await withAgentKey("claude-code:sess-llm-1", () =>
      withLlmSpan(
        {
          service: "temporal",
          callSite: "agent.plan",
          system: "anthropic",
          onTraceRecorded,
        },
        {
          model: "claude-opus-4-6",
          maxTokens: undefined,
          temperature: undefined,
          topP: undefined,
          stopSequences: undefined,
        },
        () => Promise.resolve("done"),
      ),
    );

    await flushMicrotasks();

    const spans = exporter.getFinishedSpans();
    expect(spans).toHaveLength(1);
    const span = spans[0];
    expect(span?.attributes[AGENT_KEY_ATTRIBUTE]).toBe(
      "claude-code:sess-llm-1",
    );
    expect(span?.attributes[GEN_AI_CONVERSATION_ID_ATTRIBUTE]).toBe(
      "claude-code:sess-llm-1",
    );

    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe(
      "https://agents.example.test/trpc/agents.upsertLinks",
    );
    expect(requests[0]?.authorization).toBe("Bearer llm-token");
    expect(requests[0]?.body).toEqual({
      agentKey: "claude-code:sess-llm-1",
      source: "llm-observability",
      links: [
        {
          kind: "trace",
          ref: span?.spanContext().traceId,
          title: "temporal:agent.plan",
          source: "llm-observability",
          role: "executor",
          metadata: {
            service: "temporal",
            callSite: "agent.plan",
            model: "claude-opus-4-6",
            spanName: "gen_ai.chat",
          },
        },
      ],
    });
  });

  test("propagates subject.agentKey into RepositoryOpenTelemetry parent and child spans", async () => {
    exporter.reset();
    const recordedTraceIds: string[] = [];
    const telemetry = new RepositoryOpenTelemetry({
      service: "scout-backend",
      onTraceRecorded: (event) => {
        recordedTraceIds.push(`${event.agentKey}:${event.traceId}`);
      },
    });

    await withLlmSubjectSpan(
      "scout.task",
      {
        kind: "system",
        id: "scout.match-report",
        agentKey: "temporal:wf-123",
      },
      () => {
        telemetry.onStart({
          callId: "call-agent-1",
          operationId: "ai.embed",
          provider: "openai.embedding",
          modelId: "text-embedding-3-small",
          value: "hello",
          maxRetries: 1,
          runtimeContext: {},
          headers: undefined,
          providerOptions: undefined,
          functionId: "scout.embed",
          recordInputs: false,
          recordOutputs: false,
        });
        telemetry.onEmbedStart({
          callId: "call-agent-1",
          embedCallId: "embed-agent-1",
          operationId: "ai.embed.doEmbed",
          provider: "openai.embedding",
          modelId: "text-embedding-3-small",
          values: ["hello"],
        });
        telemetry.onEmbedEnd({
          callId: "call-agent-1",
          embedCallId: "embed-agent-1",
          operationId: "ai.embed.doEmbed",
          provider: "openai.embedding",
          modelId: "text-embedding-3-small",
          values: ["hello"],
          embeddings: [[0.1]],
          usage: { tokens: 2 },
        });
        telemetry.onEnd({
          callId: "call-agent-1",
          operationId: "ai.embed",
          provider: "openai.embedding",
          modelId: "text-embedding-3-small",
          value: "hello",
          embedding: [0.1],
          usage: { tokens: 2 },
          warnings: [],
          runtimeContext: {},
          providerMetadata: undefined,
          response: undefined,
        });
        return Promise.resolve();
      },
    );

    const spans = exporter.getFinishedSpans();
    const parent = spans.find((span) => span.name === "gen_ai.embeddings");
    const child = spans.find((span) =>
      span.name.startsWith("embeddings text-embedding-3-small"),
    );

    expect(parent?.attributes[AGENT_KEY_ATTRIBUTE]).toBe("temporal:wf-123");
    expect(parent?.attributes[GEN_AI_CONVERSATION_ID_ATTRIBUTE]).toBe(
      "temporal:wf-123",
    );
    expect(child?.attributes[AGENT_KEY_ATTRIBUTE]).toBe("temporal:wf-123");
    expect(child?.attributes[GEN_AI_CONVERSATION_ID_ATTRIBUTE]).toBe(
      "temporal:wf-123",
    );
    expect(recordedTraceIds).toEqual([
      `temporal:wf-123:${String(parent?.spanContext().traceId)}`,
    ]);
  });
});

describe("agentKey span attribution (Claude & Codex wrappers)", () => {
  test("stamps agent.key and emits trace link for traceClaudeAgent and attachCodexTrace", async () => {
    exporter.reset();
    const recorded: RecordedTraceEvent[] = [];
    const onTraceRecorded = (event: RecordedTraceEvent) => {
      recorded.push(event);
    };

    for await (const _msg of traceClaudeAgent(
      {
        service: "temporal",
        callSite: "claude.worker",
        agentKey: "claude-code:worker-1",
        onTraceRecorded,
        request: {
          model: "claude-opus-4-6",
          prompt: "hello",
          options: undefined,
        },
      },
      fakeClaudeStream,
    )) {
      // consume
    }

    const parser = createCodexJsonlParser();
    const codexTrace = attachCodexTrace(parser, {
      service: "temporal",
      callSite: "codex.worker",
      model: "gpt-5.4",
      agentKey: "codex:worker-2",
      onTraceRecorded,
    });
    parser.push(`${JSON.stringify({ type: "turn.started" })}\n`);
    parser.push(
      `${JSON.stringify({
        type: "turn.completed",
        usage: { input_tokens: 3, output_tokens: 4 },
      })}\n`,
    );
    parser.finish();
    codexTrace.end("success");

    const spans = exporter.getFinishedSpans();
    const claudeSpan = spans.find((span) => span.name === "gen_ai.chat");
    const codexRun = spans.find((span) => span.name === "codex.agent.run");
    const codexTurn = spans.find((span) => span.name === "codex.agent.turn");

    expect(claudeSpan?.attributes[AGENT_KEY_ATTRIBUTE]).toBe(
      "claude-code:worker-1",
    );
    expect(claudeSpan?.attributes[GEN_AI_CONVERSATION_ID_ATTRIBUTE]).toBe(
      "claude-code:worker-1",
    );
    expect(codexRun?.attributes[AGENT_KEY_ATTRIBUTE]).toBe("codex:worker-2");
    expect(codexRun?.attributes[GEN_AI_CONVERSATION_ID_ATTRIBUTE]).toBe(
      "codex:worker-2",
    );
    expect(codexTurn?.attributes[AGENT_KEY_ATTRIBUTE]).toBe("codex:worker-2");
    expect(codexTurn?.attributes[GEN_AI_CONVERSATION_ID_ATTRIBUTE]).toBe(
      "codex:worker-2",
    );

    expect(recorded).toEqual([
      expect.objectContaining({
        agentKey: "claude-code:worker-1",
        traceId: claudeSpan?.spanContext().traceId,
        spanName: "gen_ai.chat",
      }),
      expect.objectContaining({
        agentKey: "codex:worker-2",
        traceId: codexRun?.spanContext().traceId,
        spanName: "codex.agent.run",
      }),
    ]);
  });

  test("createAgentTraceLinkRecorder is a no-op when baseUrl is unset", async () => {
    const { requests, fetch: fetchMock } = createRecordedRegistryFetch();
    const recorder = createAgentTraceLinkRecorder({ fetch: fetchMock });
    recorder({
      agentKey: "codex:noop-1",
      traceId: "abcdef1234567890",
      service: "temporal",
      callSite: "test",
    });
    await flushMicrotasks();
    expect(requests).toHaveLength(0);
  });
});
