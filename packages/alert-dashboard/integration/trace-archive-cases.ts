import { TracesSearchResponseSchema } from "@shepherdjerred/llm-observability/llm-traces";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";

import { createTracesServerModule } from "#modules/traces/server.ts";
import { mountModules } from "#server/platform/module";
import { pgFixture } from "./postgres-fixture.ts";

const NOW_MS = 1_795_550_400_000;
const TRACE_A = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const TRACE_B = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const TRACE_OLD = "cccccccccccccccccccccccccccccccc";

function buildSeedRows() {
  return [
    {
      s3Key: `llm/scout-backend/openai/2026/11/24/${TRACE_A}-s1.json.gz`,
      traceId: TRACE_A,
      spanId: "s1",
      capturedAtMs: NOW_MS - 120_000,
      service: "scout-backend",
      provider: "openai",
      callSite: "match-review",
      requestModel: "gpt-5.4",
      responseModel: "gpt-5.4",
      responseId: "resp-1",
      finishReason: "stop",
      inputTokens: 400,
      outputTokens: 100,
      cacheReadTokens: 128,
      cacheCreationTokens: 0,
      hasToolIo: true,
      bytesCompressed: 350,
      bytesUncompressed: 1100,
    },
    {
      s3Key: `llm/scout-backend/openai/2026/11/24/${TRACE_A}-s2.json.gz`,
      traceId: TRACE_A,
      spanId: "s2",
      capturedAtMs: NOW_MS - 115_000,
      service: "scout-backend",
      provider: "openai",
      callSite: "match-summary",
      requestModel: "gpt-5.4-mini",
      responseModel: "gpt-5.4-mini",
      responseId: "resp-2",
      finishReason: "error",
      inputTokens: 200,
      outputTokens: 50,
      cacheReadTokens: 0,
      cacheCreationTokens: 32,
      hasToolIo: false,
      bytesCompressed: 220,
      bytesUncompressed: 700,
    },
    {
      s3Key: `llm/birmel/anthropic/2026/11/24/${TRACE_B}-s1.json.gz`,
      traceId: TRACE_B,
      spanId: "s1",
      capturedAtMs: NOW_MS - 60_000,
      service: "birmel",
      provider: "anthropic",
      callSite: "discord-reply",
      requestModel: "claude-sonnet-4-5",
      responseModel: "claude-sonnet-4-5",
      responseId: "msg-1",
      finishReason: "stop",
      inputTokens: 800,
      outputTokens: 300,
      cacheReadTokens: 512,
      cacheCreationTokens: 64,
      hasToolIo: false,
      bytesCompressed: 600,
      bytesUncompressed: 2100,
    },
    {
      s3Key: `llm/scout-backend/openai/2025/01/01/${TRACE_OLD}-s1.json.gz`,
      traceId: TRACE_OLD,
      spanId: "s1",
      capturedAtMs: NOW_MS - 400 * 86_400_000,
      service: "scout-backend",
      provider: "openai",
      callSite: "legacy-job",
      requestModel: "gpt-4.1",
      responseModel: "gpt-4.1",
      responseId: null,
      finishReason: "stop",
      inputTokens: 100,
      outputTokens: 20,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      hasToolIo: false,
      bytesCompressed: 100,
      bytesUncompressed: 300,
    },
  ];
}

export function registerTraceArchiveCases(): void {
  describe("PostgreSQL LLM trace archive store", () => {
    it("ingests spans, recomputes rollups, preserves monotonic watermarks, filters, paginates, and prunes", async () => {
      expect(await pgFixture.traceArchiveStore.ping()).toBe(true);

      const firstIngest = await pgFixture.traceArchiveStore.ingest({
        rows: buildSeedRows(),
        watermarks: [
          {
            prefix: "llm/scout-backend/openai",
            lastDateKey: "2026/11/24",
            updatedAtMs: NOW_MS - 10_000,
          },
        ],
        retentionCutoffMs: NOW_MS - 365 * 86_400_000,
      });

      expect(firstIngest).toEqual({
        upsertedSpans: 4,
        updatedTraces: 3,
        prunedSpans: 1,
      });

      // Watermark must remain monotonic on older updates.
      await pgFixture.traceArchiveStore.ingest({
        rows: [],
        watermarks: [
          {
            prefix: "llm/scout-backend/openai",
            lastDateKey: "2026/11/20",
            updatedAtMs: NOW_MS - 90_000,
          },
        ],
      });
      const wm = await pgFixture.traceArchiveStore.watermarks();
      expect(wm).toEqual({
        watermarks: [
          {
            prefix: "llm/scout-backend/openai",
            lastDateKey: "2026/11/24",
            updatedAtMs: NOW_MS - 10_000,
          },
        ],
        totalSpans: 3,
        totalTraces: 2,
      });

      const facets = await pgFixture.traceArchiveStore.facets();
      expect(facets).toEqual({
        indexedTraces: 2,
        indexedSpans: 3,
        latestWatermarkUpdatedAtMs: NOW_MS - 10_000,
        services: ["birmel", "scout-backend"],
        workloads: ["discord-reply", "match-review", "match-summary"],
        providers: ["anthropic", "openai"],
        models: ["claude-sonnet-4-5", "gpt-5.4", "gpt-5.4-mini"],
      });

      const page1 = await pgFixture.traceArchiveStore.searchTraces(
        { source: "archive", range: "24h", status: "all", limit: 1 },
        NOW_MS,
      );
      expect(page1.items.map((item) => item.traceId)).toEqual([TRACE_B]);
      expect(page1.truncated).toBe(true);
      expect(page1.nextCursor).not.toBeNull();

      const page2 = await pgFixture.traceArchiveStore.searchTraces(
        {
          source: "archive",
          range: "24h",
          status: "all",
          limit: 5,
          cursor: page1.nextCursor ?? undefined,
        },
        NOW_MS,
      );
      expect(page2.items.map((item) => item.traceId)).toEqual([TRACE_A]);
      expect(page2.truncated).toBe(false);
      expect(page2.items[0]).toMatchObject({
        spanCount: 2,
        errorCount: 1,
        durationMs: 5000,
        inputTokens: 600,
        outputTokens: 150,
        cachedInputTokens: 128,
        hasToolIo: true,
      });

      const bySecondaryModel = await pgFixture.traceArchiveStore.searchTraces(
        {
          source: "archive",
          range: "24h",
          model: "gpt-5.4-mini",
          status: "error",
          limit: 50,
        },
        NOW_MS,
      );
      expect(bySecondaryModel.items.map((item) => item.traceId)).toEqual([
        TRACE_A,
      ]);

      const byQuery = await pgFixture.traceArchiveStore.searchTraces(
        {
          source: "archive",
          range: "24h",
          status: "all",
          q: "MATCH-SUMMARY",
          limit: 50,
        },
        NOW_MS,
      );
      expect(byQuery.items.map((item) => item.traceId)).toEqual([TRACE_A]);

      const spans = await pgFixture.traceArchiveStore.spansForTrace(TRACE_A);
      expect(spans.map((span) => span.spanId)).toEqual(["s1", "s2"]);

      const summaries = await pgFixture.traceArchiveStore.summariesByTraceIds([
        TRACE_A,
        TRACE_B,
      ]);
      expect(summaries.size).toBe(2);
    });

    it("serves trace archive routes and readiness through createTracesServerModule on PostgreSQL", async () => {
      await pgFixture.traceArchiveStore.ingest({
        rows: buildSeedRows().slice(0, 3),
        watermarks: [],
      });

      const token = "pg-traces-test-token-with-32-characters";
      const mod = createTracesServerModule({
        store: pgFixture.traceArchiveStore,
        tempo: null,
        opsIngestToken: token,
        now: () => NOW_MS,
      });
      const app = new Hono();
      mountModules(app, [mod]);

      const readyRes = await app.request("/readyz/traces");
      expect(readyRes.status).toBe(200);

      const searchRes = await app.request(
        "/api/traces/search?source=archive&range=24h",
      );
      expect(searchRes.status).toBe(200);
      const searchJson = TracesSearchResponseSchema.parse(
        await searchRes.json(),
      );
      expect(searchJson.items.map((item) => item.traceId)).toEqual([
        TRACE_B,
        TRACE_A,
      ]);
    });
  });
}
