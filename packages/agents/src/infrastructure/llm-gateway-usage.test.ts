import { describe, expect, it, vi } from "vitest";
import type { AgentRecord } from "#shared/contract.ts";
import {
  createLlmGatewayUsageClient,
  createNoopUsageClient,
  joinUsageRowsToAgents,
  sumUsageSummaries,
} from "#infrastructure/llm-gateway-usage.ts";

const NOW_ISO = "2026-12-20T20:00:00.000Z";

function makeAgent(overrides: Partial<AgentRecord> = {}): AgentRecord {
  return {
    id: crypto.randomUUID(),
    key: "claude-code:sess-1",
    kind: "agent",
    name: "Test Agent",
    initiator: "human",
    parentKey: null,
    launchId: null,
    hostname: "karpathy",
    machineId: "karpathy",
    platform: "linux",
    harness: "claude-code",
    harnessVersion: null,
    executable: null,
    model: "claude-opus-4-6",
    effort: null,
    sessionId: null,
    sessionFile: null,
    sessionLink: null,
    brimSessionId: null,
    costProvenance: null,
    herdrCoreId: "karpathy",
    hcTerminal: "t16w",
    hcAddress: "hc://karpathy/t16w",
    herdrSpace: null,
    herdrSpaceName: null,
    herdrTab: null,
    herdrTabName: null,
    herdrPane: null,
    status: "active",
    terminalState: null,
    startedAt: NOW_ISO,
    lastHeartbeatAt: NOW_ISO,
    lastActivityAt: NOW_ISO,
    endedAt: null,
    exitReason: null,
    seenCount: 1,
    firstMetadata: {},
    metadata: {},
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    ...overrides,
  };
}

function makeSummary(turns: number, costUsd: number, inputTokens: number) {
  return {
    turns,
    inputTokens,
    cachedInputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: turns * 10,
    reasoningTokens: 0,
    totalTokens: inputTokens + turns * 10,
    costUsd,
    lastSeenAt: NOW_ISO,
    billingMode: "api" as const,
    providers: ["anthropic"],
    models: ["claude-opus-4-6"],
  };
}

describe("joinUsageRowsToAgents matching precedence", () => {
  it("prefers launchId > sessionId > agentKey > live (machineId||hostname)+hcTerminal", () => {
    const full = makeAgent({
      key: "claude-code:full",
      launchId: "launch-1",
      sessionId: "sess-1",
      machineId: "karpathy",
      hcTerminal: "t16w",
    });
    const sessionOnly = makeAgent({
      key: "claude-code:sess-only",
      launchId: "launch-missing",
      sessionId: "sess-2",
      machineId: "karpathy",
      hcTerminal: "t5d",
    });
    const keyOnly = makeAgent({
      key: "claude-code:key-only",
      sessionId: "sess-missing",
      machineId: "macbook",
      hcTerminal: "t9a",
    });
    const hostFallbackLive = makeAgent({
      key: "codex:live-host",
      machineId: null,
      hostname: "macbook",
      hcTerminal: "t3b",
      status: "idle",
    });
    const hostFallbackEnded = makeAgent({
      key: "codex:ended-host",
      machineId: "macbook",
      hcTerminal: "t4c",
      status: "ended",
    });

    const rows = [
      {
        launchId: "launch-1",
        sessionId: null,
        agentKey: null,
        host: null,
        hcTerminal: null,
        summary: makeSummary(1, 0.1, 100),
      },
      {
        launchId: null,
        sessionId: "sess-1",
        agentKey: null,
        host: null,
        hcTerminal: null,
        summary: makeSummary(2, 0.2, 200),
      },
      {
        launchId: null,
        sessionId: "sess-2",
        agentKey: null,
        host: null,
        hcTerminal: null,
        summary: makeSummary(3, 0.3, 300),
      },
      {
        launchId: null,
        sessionId: null,
        agentKey: "claude-code:key-only",
        host: null,
        hcTerminal: null,
        summary: makeSummary(4, 0.4, 400),
      },
      {
        launchId: null,
        sessionId: null,
        agentKey: null,
        host: "macbook",
        hcTerminal: "t3b",
        summary: makeSummary(5, 0.5, 500),
      },
      {
        launchId: null,
        sessionId: null,
        agentKey: null,
        host: "macbook",
        hcTerminal: "t4c",
        summary: makeSummary(6, 0.6, 600),
      },
    ];

    const joined = joinUsageRowsToAgents(
      [full, sessionOnly, keyOnly, hostFallbackLive, hostFallbackEnded],
      rows,
    );
    expect(joined[full.key]?.turns).toBe(1);
    expect(joined[sessionOnly.key]?.turns).toBe(3);
    expect(joined[keyOnly.key]?.turns).toBe(4);
    expect(joined[hostFallbackLive.key]?.turns).toBe(5);
    expect(joined[hostFallbackEnded.key]).toBeUndefined();
  });

  it("aggregates multiple rows matching the same agent and sums subtree usage", () => {
    const agent = makeAgent({
      key: "claude-code:multi",
      launchId: "launch-multi",
    });
    const joined = joinUsageRowsToAgents(
      [agent],
      [
        {
          launchId: "launch-multi",
          sessionId: null,
          agentKey: null,
          host: null,
          hcTerminal: null,
          summary: {
            ...makeSummary(2, 0.25, 1000),
            billingMode: "api",
            providers: ["anthropic"],
            models: ["claude-opus-4-6"],
          },
        },
        {
          launchId: "launch-multi",
          sessionId: null,
          agentKey: null,
          host: null,
          hcTerminal: null,
          summary: {
            ...makeSummary(3, 0.15, 500),
            billingMode: "subscription",
            providers: ["openai"],
            models: ["gpt-5.4"],
            lastSeenAt: "2026-12-20T21:00:00.000Z",
          },
        },
      ],
    );
    expect(joined[agent.key]).toMatchObject({
      turns: 5,
      inputTokens: 1500,
      outputTokens: 50,
      billingMode: "mixed",
      providers: ["anthropic", "openai"],
      models: ["claude-opus-4-6", "gpt-5.4"],
      lastSeenAt: "2026-12-20T21:00:00.000Z",
    });
    expect(joined[agent.key]?.costUsd).toBeCloseTo(0.4, 6);
    expect(sumUsageSummaries([])).toBeNull();
  });
});

describe("createLlmGatewayUsageClient caching and graceful degradation", () => {
  it("caches responses for TTL and refreshes after expiry", async () => {
    let clock = 1_000_000;
    let calls = 0;
    const fetchMock = vi.fn(
      async (input: string | URL | Request, init?: RequestInit) => {
        calls += 1;
        const parsedUrl = new URL(
          input instanceof Request
            ? input.url
            : input instanceof URL
              ? input.href
              : input,
        );
        expect(`${parsedUrl.origin}${parsedUrl.pathname}`).toBe(
          "http://llm-gateway.test:7480/admin/v1/usage/sessions",
        );
        expect(parsedUrl.searchParams.get("launch_ids")).toBe("launch-cache");
        expect(parsedUrl.searchParams.get("agent_keys")).toBe(
          "claude-code:sess-1",
        );
        expect(parsedUrl.searchParams.get("since")).toBe(
          "2026-12-20T19:00:00.000Z",
        );
        expect(parsedUrl.searchParams.get("limit")).toBe("500");
        const headers = new Headers(init?.headers);
        expect(headers.get("authorization")).toBe("Bearer secret-admin");
        return Response.json([
          {
            launch_id: "launch-cache",
            agent_key: null,
            session_id: null,
            host: "karpathy",
            hc_terminal: "t16w",
            provider: "anthropic",
            caller: "claude-code",
            billing_mode: "subscription",
            latest_model: "claude-opus-4-6",
            turn_count: calls,
            input_tokens: calls * 100,
            cached_input_tokens: 50,
            cache_read_tokens: 10,
            cache_write_tokens: 5,
            output_tokens: calls * 20,
            reasoning_tokens: 0,
            cost_usd: calls * 0.05,
            last_turn_at: NOW_ISO,
            last_trace_id: "0123456789abcdef0123456789abcdef",
          },
        ]);
      },
    );

    const client = createLlmGatewayUsageClient({
      adminUrl: "http://llm-gateway.test:7480/",
      adminToken: "secret-admin",
      cacheTtlMs: 15_000,
      fetch: fetchMock,
      now: () => clock,
    });

    const agent = makeAgent({ launchId: "launch-cache" });
    const first = await client.resolveUsageForAgents([agent]);
    expect(first[agent.key]).toMatchObject({
      turns: 1,
      inputTokens: 100,
      cachedInputTokens: 50,
      cacheReadTokens: 10,
      cacheWriteTokens: 5,
      outputTokens: 20,
      billingMode: "subscription",
      providers: ["anthropic"],
      models: ["claude-opus-4-6"],
      lastSeenAt: NOW_ISO,
    });
    expect(calls).toBe(1);

    clock += 10_000;
    const second = await client.resolveUsageForAgents([agent]);
    expect(second[agent.key]?.turns).toBe(1);
    expect(calls).toBe(1);

    clock += 6000;
    const third = await client.resolveUsageForAgents([agent]);
    expect(third[agent.key]?.turns).toBe(2);
    expect(calls).toBe(2);
  });

  it("degrades gracefully to empty map on 404, 5xx, timeout/network error, or unset URL", async () => {
    const agent = makeAgent({ launchId: "launch-err" });

    expect(
      await createNoopUsageClient().resolveUsageForAgents([agent]),
    ).toEqual({});
    expect(
      await createLlmGatewayUsageClient({}).resolveUsageForAgents([agent]),
    ).toEqual({});

    const notFoundClient = createLlmGatewayUsageClient({
      adminUrl: "http://llm-gateway.test:7480",
      fetch: async () => new Response("not found", { status: 404 }),
    });
    expect(await notFoundClient.resolveUsageForAgents([agent])).toEqual({});

    const errorClient = createLlmGatewayUsageClient({
      adminUrl: "http://llm-gateway.test:7480",
      fetch: async () => new Response("boom", { status: 503 }),
    });
    expect(await errorClient.resolveUsageForAgents([agent])).toEqual({});

    const timeoutClient = createLlmGatewayUsageClient({
      adminUrl: "http://llm-gateway.test:7480",
      fetch: async () => {
        throw new DOMException("The operation timed out", "TimeoutError");
      },
    });
    expect(await timeoutClient.resolveUsageForAgents([agent])).toEqual({});
  });
});
