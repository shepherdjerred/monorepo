import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { MAX_PLAN_CONTENT_BYTES } from "#shared/contract.ts";
import type { FetchLike } from "#infrastructure/llm-gateway-usage.ts";
import { buildPlanS3Key } from "#infrastructure/plan-store.ts";
import { createS3GatewayArchive } from "#infrastructure/s3-gateway-archive.ts";

const S3_CONFIG = {
  endpoint: "http://seaweedfs-s3.test:8333",
  bucket: "llm-archive",
  accessKeyId: "test-access-key",
  secretAccessKey: "test-secret-key",
  region: "us-east-1",
} as const;

const GATEWAY_CONFIG = {
  adminUrl: "http://llm-gateway.test:7480",
  adminToken: "gateway-admin-token",
} as const;

function gzipJson(value: unknown): Uint8Array {
  return Bun.gzipSync(new TextEncoder().encode(JSON.stringify(value)));
}

function buildMultiTurnFixtures() {
  const turn1Key = "llm-archive/v1/2026/12/20/trace-1/span-1.json.gz";
  const turn2Key = "llm-archive/v1/2026/12/20/trace-1/span-2.json.gz";
  const blobs = new Map<string, Uint8Array>([
    [
      `/llm-archive/${turn1Key}`,
      gzipJson({
        startedAt: "2026-12-20T18:00:00.000Z",
        endedAt: "2026-12-20T18:00:02.000Z",
        requestBody: {
          messages: [
            { role: "system", content: "You are a helpful assistant." },
            { role: "user", content: "Inspect packages/agents" },
          ],
        },
        responseBody: {
          content: [
            { type: "text", text: "Reading router.ts now." },
            {
              type: "tool_use",
              name: "read_file",
              input: { path: "packages/agents/src/server/router.ts" },
            },
          ],
        },
      }),
    ],
    [
      `/llm-archive/${turn2Key}`,
      gzipJson({
        startedAt: "2026-12-20T18:00:05.000Z",
        endedAt: "2026-12-20T18:00:08.000Z",
        requestBody: {
          messages: [
            { role: "user", content: "Inspect packages/agents" },
            {
              role: "assistant",
              content: [
                { type: "text", text: "Reading router.ts now." },
                {
                  type: "tool_use",
                  name: "read_file",
                  input: { path: "packages/agents/src/server/router.ts" },
                },
              ],
            },
            {
              role: "user",
              content: [
                {
                  type: "tool_result",
                  content: "export const appRouter = ...",
                },
              ],
            },
          ],
        },
        responseBody: [
          {
            type: "content_block_delta",
            delta: { type: "text_delta", text: "All " },
          },
          {
            type: "content_block_delta",
            delta: { type: "text_delta", text: "done." },
          },
        ],
      }),
    ],
  ]);

  const traces = [
    {
      trace_id: "trace-1",
      span_id: "span-2",
      provider: "anthropic",
      model: "claude-opus-4-6",
      caller: "claude-code",
      host: "karpathy",
      session_id: "sess-archive-1",
      archive_bucket: "llm-archive",
      archive_key: turn2Key,
      started_at: "2026-12-20T18:00:05.000Z",
    },
    {
      trace_id: "trace-1",
      span_id: "span-1",
      provider: "anthropic",
      model: "claude-opus-4-6",
      caller: "claude-code",
      host: "karpathy",
      session_id: "sess-archive-1",
      archive_bucket: "llm-archive",
      archive_key: turn1Key,
      started_at: "2026-12-20T18:00:00.000Z",
    },
  ];

  return { blobs, traces };
}

const staleGatewayFetch: FetchLike = async () =>
  Response.json([
    {
      trace_id: "unrelated-trace",
      span_id: "span-9",
      provider: "openai",
      model: "gpt-5.4",
      caller: "codex",
      host: "macbook",
      session_id: "other-session",
      archive_bucket: "llm-archive",
      archive_key: "llm-archive/v1/2026/12/20/unrelated/span-9.json.gz",
      started_at: "2026-12-20T18:00:00.000Z",
    },
  ]);

describe("createS3GatewayArchive plans", () => {
  it("uploads and reads UTF-8 markdown plans with SigV4 signing and handles 404", async () => {
    const objects = new Map<string, string>();
    const fetchMock: FetchLike = async (input) => {
      const request = input instanceof Request ? input : new Request(input);
      const url = new URL(request.url);
      expect(request.headers.get("authorization")).toMatch(
        /^AWS4-HMAC-SHA256 Credential=test-access-key\//u,
      );
      if (request.method === "PUT") {
        expect(request.headers.get("content-type")).toBe(
          "text/markdown; charset=utf-8",
        );
        objects.set(url.pathname, await request.text());
        return new Response(null, { status: 200 });
      }
      if (request.method === "GET") {
        const stored = objects.get(url.pathname);
        return stored === undefined
          ? new Response("Not Found", { status: 404 })
          : new Response(stored, { status: 200 });
      }
      return new Response("Method Not Allowed", { status: 405 });
    };

    const archive = createS3GatewayArchive({
      s3: S3_CONFIG,
      gateway: GATEWAY_CONFIG,
      fetch: fetchMock,
    });

    const markdown = "# Connected Graph Plan\n\n- Wire live SeaweedFS S3\n";
    const sha = createHash("sha256").update(markdown, "utf8").digest("hex");
    const s3Key = buildPlanS3Key("claude-code:sess/123", sha);
    expect(s3Key).toBe(`plans/v1/claude-code-sess-123/${sha}.md`);

    expect(await archive.readPlanContent(s3Key)).toBeNull();
    await archive.writePlanContent?.(s3Key, markdown);
    expect(await archive.readPlanContent(s3Key)).toBe(markdown);

    await expect(
      archive.writePlanContent?.("other-prefix/bad.md", markdown),
    ).rejects.toThrow(/Invalid plan S3 key/u);
    await expect(
      archive.writePlanContent?.(s3Key, "x".repeat(MAX_PLAN_CONTENT_BYTES + 1)),
    ).rejects.toThrow(/exceeds/u);
  });
});

describe("createS3GatewayArchive transcripts and search", () => {
  it("hydrates multi-turn gzipped ArchiveEnvelopes with deduplication and tool calls", async () => {
    const { blobs, traces } = buildMultiTurnFixtures();
    const fetchMock: FetchLike = async (input, init) => {
      const url = new URL(
        input instanceof Request
          ? input.url
          : input instanceof URL
            ? input.href
            : input,
      );
      if (url.origin === GATEWAY_CONFIG.adminUrl) {
        const headers = new Headers(
          input instanceof Request ? input.headers : init?.headers,
        );
        expect(headers.get("authorization")).toBe("Bearer gateway-admin-token");
        return Response.json(traces);
      }
      const bytes = blobs.get(url.pathname);
      return bytes === undefined
        ? new Response("Not Found", { status: 404 })
        : new Response(new Uint8Array(bytes), { status: 200 });
    };

    const archive = createS3GatewayArchive({
      s3: S3_CONFIG,
      gateway: GATEWAY_CONFIG,
      fetch: fetchMock,
    });

    const transcript = await archive.getTranscript({
      sessionId: "sess-archive-1",
      limit: 50,
      offset: 0,
    });
    expect(transcript.found).toBe(true);
    expect(transcript.totalMessages).toBe(5);
    expect(transcript.messages).toEqual([
      {
        role: "user",
        text: "Inspect packages/agents",
        timestamp: "2026-12-20T18:00:00.000Z",
      },
      {
        role: "assistant",
        text: "Reading router.ts now.",
        timestamp: "2026-12-20T18:00:02.000Z",
      },
      {
        role: "assistant",
        text: '{"path":"packages/agents/src/server/router.ts"}',
        toolName: "read_file",
        timestamp: "2026-12-20T18:00:02.000Z",
      },
      {
        role: "tool",
        text: "export const appRouter = ...",
        timestamp: "2026-12-20T18:00:05.000Z",
      },
      {
        role: "assistant",
        text: "All done.",
        timestamp: "2026-12-20T18:00:08.000Z",
      },
    ]);

    const hits = await archive.searchTranscripts("claude-opus-4-6", 10, [
      "claude-code:sess-archive-1",
    ]);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      kind: "transcript",
      agentKey: "claude-code:sess-archive-1",
      ref: "sess-archive-1",
    });
  });

  it("ignores unrelated rows when gateway ignores launch_id and degrades gracefully on errors", async () => {
    const archive = createS3GatewayArchive({
      s3: S3_CONFIG,
      gateway: GATEWAY_CONFIG,
      fetch: staleGatewayFetch,
    });
    const transcript = await archive.getTranscript({
      launchId: "launch-not-supported-yet",
      limit: 50,
      offset: 0,
    });
    expect(transcript.found).toBe(false);
    expect(transcript.messages).toEqual([]);

    const failingArchive = createS3GatewayArchive({
      s3: S3_CONFIG,
      gateway: GATEWAY_CONFIG,
      fetch: async () => new Response("down", { status: 503 }),
    });
    const failedTranscript = await failingArchive.getTranscript({
      sessionId: "sess-1",
      limit: 10,
      offset: 0,
    });
    expect(failedTranscript.found).toBe(false);
    expect(await failingArchive.searchTranscripts("anything", 10)).toEqual([]);
  });
});

describe("createS3GatewayArchive SSE wrappers and targeted search", () => {
  it("extracts wrapped SSE envelopes, preserves text-before-tool order, deduplicates suffix overlaps, and finds older sessions", async () => {
    const turn1Key = "llm-archive/v1/2026/12/20/sse-wrap/span-1.json.gz";
    const turn2Key = "llm-archive/v1/2026/12/20/sse-wrap/span-2.json.gz";
    const blobs = new Map<string, Uint8Array>([
      [
        `/llm-archive/${turn1Key}`,
        gzipJson({
          startedAt: "2026-12-20T17:00:00.000Z",
          endedAt: "2026-12-20T17:00:02.000Z",
          requestBody: {
            messages: [
              { role: "user", content: "Turn 1 prompt" },
              { role: "assistant", content: "Turn 1 reply" },
              { role: "user", content: "Turn 2 prompt" },
            ],
          },
          responseBody: {
            sse: true,
            truncated: false,
            events: [
              {
                type: "content_block_start",
                content_block: { type: "text" },
              },
              {
                type: "content_block_delta",
                delta: { type: "text_delta", text: "Let me check." },
              },
              { type: "content_block_stop" },
              {
                type: "content_block_start",
                content_block: { type: "tool_use", name: "bash" },
              },
              {
                type: "content_block_delta",
                delta: {
                  type: "input_json_delta",
                  partial_json: '{"cmd":"ls"}',
                },
              },
              { type: "content_block_stop" },
            ],
          },
        }),
      ],
      [
        `/llm-archive/${turn2Key}`,
        gzipJson({
          startedAt: "2026-12-20T17:00:05.000Z",
          endedAt: "2026-12-20T17:00:06.000Z",
          requestBody: {
            // Compacted history starts mid-conversation (suffix overlap)
            messages: [
              { role: "user", content: "Turn 2 prompt" },
              {
                role: "assistant",
                content: [
                  { type: "text", text: "Let me check." },
                  { type: "tool_use", name: "bash", input: { cmd: "ls" } },
                ],
              },
              { role: "user", content: "Follow-up prompt" },
            ],
          },
          responseBody: {
            sse: true,
            truncated: false,
            events: [
              {
                type: "content_block_delta",
                delta: { type: "text_delta", text: "Follow-up answer" },
              },
            ],
          },
        }),
      ],
    ]);

    const oldSessionTraces = [
      {
        trace_id: "sse-wrap",
        span_id: "span-1",
        provider: "anthropic",
        model: "claude-opus-4-6",
        caller: "claude-code",
        host: "karpathy",
        session_id: "sess-old-999",
        archive_bucket: "llm-archive",
        archive_key: turn1Key,
        started_at: "2026-12-20T17:00:00.000Z",
      },
      {
        trace_id: "sse-wrap",
        span_id: "span-2",
        provider: "anthropic",
        model: "claude-opus-4-6",
        caller: "claude-code",
        host: "karpathy",
        session_id: "sess-old-999",
        archive_bucket: "llm-archive",
        archive_key: turn2Key,
        started_at: "2026-12-20T17:00:05.000Z",
      },
    ];

    const archive = createS3GatewayArchive({
      s3: S3_CONFIG,
      gateway: GATEWAY_CONFIG,
      fetch: async (input) => {
        const url = new URL(
          input instanceof Request
            ? input.url
            : input instanceof URL
              ? input.href
              : input,
        );
        if (url.origin === GATEWAY_CONFIG.adminUrl) {
          // Global recent query returns empty; targeted session_id lookup returns old session
          if (url.searchParams.get("session_id") === "sess-old-999") {
            return Response.json(oldSessionTraces);
          }
          return Response.json([]);
        }
        const bytes = blobs.get(url.pathname);
        return bytes === undefined
          ? new Response("Not Found", { status: 404 })
          : new Response(new Uint8Array(bytes), { status: 200 });
      },
    });

    const transcript = await archive.getTranscript({
      sessionId: "sess-old-999",
      limit: 50,
      offset: 0,
    });
    expect(transcript.found).toBe(true);
    expect(
      transcript.messages.map((m) => [m.role, m.toolName ?? null, m.text]),
    ).toEqual([
      ["user", null, "Turn 1 prompt"],
      ["assistant", null, "Turn 1 reply"],
      ["user", null, "Turn 2 prompt"],
      ["assistant", null, "Let me check."],
      ["assistant", "bash", '{"cmd":"ls"}'],
      ["user", null, "Follow-up prompt"],
      ["assistant", null, "Follow-up answer"],
    ]);

    const hits = await archive.searchTranscripts("sess-old-999", 10);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.ref).toBe("sess-old-999");
  });
});
