import {
  createRecordedRegistryFetch,
  flushMicrotasks,
} from "@shepherdjerred/agent-identity/testing";
import { describe, expect, it } from "vitest";
import { ActorMetadataSchema, ActorSchema } from "#shared/contract.ts";
import {
  buildAgentUrl,
  createArtifactsAgentsReporter,
  createArtifactsAgentsReporterFromEnv,
  isPlanArtifact,
  NOOP_ARTIFACTS_AGENTS_REPORTER,
} from "#infrastructure/agents-registry.ts";
import {
  ownerFromActor,
  resolveBoardOwners,
  type BoardOwnerRow,
} from "./views.ts";
import type { Caller } from "./types.ts";

const NULLABLE_AGENT_FIELDS = [
  "parentKey",
  "launchId",
  "harnessVersion",
  "executable",
  "model",
  "effort",
  "sessionId",
  "sessionFile",
  "sessionLink",
  "brimSessionId",
  "costProvenance",
  "herdrCoreId",
  "hcTerminal",
  "hcAddress",
  "herdrSpace",
  "herdrSpaceName",
  "herdrTab",
  "herdrTabName",
  "herdrPane",
  "terminalState",
  "endedAt",
  "exitReason",
] as const;

function makeAgentRecord(overrides: Record<string, unknown> = {}) {
  const nulls = Object.fromEntries(
    NULLABLE_AGENT_FIELDS.map((field) => [field, null]),
  );
  return {
    ...nulls,
    id: "11111111-1111-4111-8111-111111111111",
    key: "claude-code:sess-art-1",
    kind: "agent",
    name: "Claude",
    hostname: "karpathy.local",
    machineId: "karpathy",
    platform: "linux",
    harness: "claude-code",
    status: "active",
    startedAt: "2026-12-22T20:00:00.000Z",
    lastHeartbeatAt: "2026-12-22T20:01:00.000Z",
    lastActivityAt: "2026-12-22T20:01:00.000Z",
    seenCount: 1,
    firstMetadata: {},
    metadata: {},
    createdAt: "2026-12-22T20:00:00.000Z",
    updatedAt: "2026-12-22T20:01:00.000Z",
    ...overrides,
  };
}

function requestUrl(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.toString() : input.url;
}

function makeCaller(metadata: Caller["metadata"] = {}): Caller {
  return {
    id: "actor-1",
    key: "claude-code:sess-art-1",
    kind: "agent",
    name: "Claude",
    workspaceKey: "macbook:/repo",
    metadata,
  };
}

describe("Artifacts ActorMetadataSchema & AgentsRegistryClient", () => {
  it("accepts legacy and extended AgentMetadata fields", () => {
    const actor = ActorSchema.parse({
      key: "codex:sess-1",
      kind: "agent",
      name: "Codex",
      metadata: {
        harness: "codex",
        herdrWorkspace: "ws-1",
        effort: "high",
        sessionFile: "/tmp/rollout.jsonl",
        herdrCoreId: "core-1",
        machineId: "macbook",
        launchId: "launch-1",
        brimSessionId: "brim-1",
        costProvenance: "api_billed",
        herdrSpaceName: "monorepo",
        herdrTabName: "artifacts",
        herdrPane: "pane-1",
      },
    });
    expect(ActorMetadataSchema.parse(actor.metadata).effort).toBe("high");
    expect(actor.metadata.herdrSpaceName).toBe("monorepo");
  });

  it("is a no-op when AGENTS_API_URL is unset", async () => {
    const { requests, fetch: fetchMock } = createRecordedRegistryFetch();
    const reporter = createArtifactsAgentsReporterFromEnv(
      {},
      { fetch: fetchMock },
    );
    expect(reporter.enabled).toBe(false);

    reporter.recordArtifactPublished(makeCaller(), {
      artifactId: "11111111-1111-4111-8111-111111111111",
      kind: "html",
      boardSlug: "demo",
      versionNumber: 1,
      title: "Preview",
      entryPath: "index.html",
      reviewUrl:
        "https://artifacts.example.test/a/11111111-1111-4111-8111-111111111111",
    });

    await flushMicrotasks();
    expect(requests).toHaveLength(0);
  });

  it("emits only an artifact link for non-plan artifacts", async () => {
    const { requests, fetch: fetchMock } = createRecordedRegistryFetch();
    const reporter = createArtifactsAgentsReporter({
      baseUrl: "https://agents.example.test",
      token: "art-token",
      fetch: fetchMock,
    });

    reporter.recordArtifactPublished(makeCaller({ harness: "claude-code" }), {
      artifactId: "11111111-1111-4111-8111-111111111111",
      kind: "html",
      boardSlug: "ui-options",
      versionNumber: 2,
      title: "Implementation Plan Mockup",
      entryPath: "plan.html",
      reviewUrl:
        "https://artifacts.example.test/a/11111111-1111-4111-8111-111111111111",
    });

    await flushMicrotasks();

    const registerCalls = requests.filter((req) =>
      req.url.endsWith("/trpc/agents.register"),
    );
    const linkCalls = requests.filter((req) =>
      req.url.endsWith("/trpc/agents.upsertLinks"),
    );
    expect(registerCalls).toHaveLength(1);
    expect(registerCalls[0]?.authorization).toBe("Bearer art-token");
    expect(linkCalls).toHaveLength(1);
    expect(linkCalls[0]?.body).toEqual({
      agentKey: "claude-code:sess-art-1",
      source: "artifacts",
      links: [
        {
          kind: "artifact",
          ref: "11111111-1111-4111-8111-111111111111",
          title: "Implementation Plan Mockup",
          url: "https://artifacts.example.test/a/11111111-1111-4111-8111-111111111111",
          source: "artifacts",
          role: "publisher",
          metadata: {
            kind: "html",
            boardSlug: "ui-options",
            versionNumber: 2,
          },
        },
      ],
    });
  });

  it("emits both artifact and plan links for markdown plans via metadata.plan, title, or entryPath", async () => {
    expect(
      isPlanArtifact(
        { metadata: { plan: "rollout" } },
        { kind: "markdown", title: "Spec", entryPath: "notes.md" },
      ),
    ).toBe(true);
    expect(
      isPlanArtifact(
        { metadata: {} },
        { kind: "markdown", title: "Migration Plan", entryPath: "doc.md" },
      ),
    ).toBe(true);
    expect(
      isPlanArtifact(
        { metadata: {} },
        { kind: "markdown", title: "Overview", entryPath: "docs/plan.md" },
      ),
    ).toBe(true);
    expect(
      isPlanArtifact(
        { metadata: {} },
        { kind: "markdown", title: "Release Notes", entryPath: "notes.md" },
      ),
    ).toBe(false);

    const { requests, fetch: fetchMock } = createRecordedRegistryFetch();
    const reporter = createArtifactsAgentsReporterFromEnv(
      {
        AGENTS_API_URL: "https://agents.example.test",
        AGENTS_SERVICE_TOKEN: "art-token",
      },
      { fetch: fetchMock },
    );

    reporter.recordArtifactPublished(
      makeCaller({ plan: "central-agent-registry" }),
      {
        artifactId: "22222222-2222-4222-8222-222222222222",
        kind: "markdown",
        boardSlug: "plans",
        versionNumber: 1,
        title: "Architecture Spec",
        entryPath: "spec.md",
        reviewUrl:
          "https://artifacts.example.test/a/22222222-2222-4222-8222-222222222222",
      },
    );

    await flushMicrotasks();

    const linkCalls = requests.filter((req) =>
      req.url.endsWith("/trpc/agents.upsertLinks"),
    );
    expect(linkCalls).toHaveLength(1);
    expect(linkCalls[0]?.body).toEqual({
      agentKey: "claude-code:sess-art-1",
      source: "artifacts",
      links: [
        {
          kind: "artifact",
          ref: "22222222-2222-4222-8222-222222222222",
          title: "Architecture Spec",
          url: "https://artifacts.example.test/a/22222222-2222-4222-8222-222222222222",
          source: "artifacts",
          role: "publisher",
          metadata: {
            kind: "markdown",
            boardSlug: "plans",
            versionNumber: 1,
          },
        },
        {
          kind: "plan",
          ref: "22222222-2222-4222-8222-222222222222",
          title: "Architecture Spec",
          url: "https://artifacts.example.test/a/22222222-2222-4222-8222-222222222222",
          source: "artifacts",
          role: "author",
          metadata: {
            kind: "markdown",
            boardSlug: "plans",
            versionNumber: 1,
          },
        },
      ],
    });
  });

  it("swallows network errors in best-effort mode", async () => {
    const errors: string[] = [];
    const reporter = createArtifactsAgentsReporter({
      baseUrl: "https://agents.example.test",
      fetch: () => Promise.reject(new Error("boom")),
      onError: (error) => {
        errors.push(error.code);
      },
    });

    reporter.recordArtifactPublished(makeCaller(), {
      artifactId: "33333333-3333-4333-8333-333333333333",
      kind: "markdown",
      boardSlug: "plans",
      versionNumber: 1,
      title: "Plan",
      entryPath: "plan.md",
      reviewUrl:
        "https://artifacts.example.test/a/33333333-3333-4333-8333-333333333333",
    });

    await flushMicrotasks();
    expect(errors).toEqual(["network", "network"]);
  });
});

describe("Artifacts Agents lookup & board owner enrichment", () => {
  it("lookupAgents returns empty map when disabled", async () => {
    const reporter = createArtifactsAgentsReporterFromEnv({});
    const result = await reporter.lookupAgents(["claude-code:sess-1"]);
    expect(result.size).toBe(0);
  });

  it("lookupAgents enriches status, device, harness, and agentUrl with short-TTL caching", async () => {
    let nowMs = 1_000_000;
    let calls = 0;
    const requestedUrls: string[] = [];

    const reporter = createArtifactsAgentsReporter({
      baseUrl: "http://agents.agents.svc.cluster.local:3000",
      publicUrl: "https://agents.tailnet-1a49.ts.net/",
      token: "svc-token",
      cacheTtlMs: 15_000,
      now: () => nowMs,
      fetch: (input) => {
        calls += 1;
        requestedUrls.push(requestUrl(input));
        return Promise.resolve(
          Response.json({
            result: {
              data: {
                items: [
                  makeAgentRecord({ status: calls === 1 ? "active" : "idle" }),
                ],
                nextCursor: null,
                total: 1,
              },
            },
          }),
        );
      },
    });

    const first = await reporter.lookupAgents([
      "claude-code:sess-art-1",
      "codex:missing",
    ]);
    expect(calls).toBe(1);
    expect(requestedUrls[0]).toContain("/trpc/agents.list?input=");
    expect(first.size).toBe(1);
    expect(first.get("claude-code:sess-art-1")).toEqual({
      key: "claude-code:sess-art-1",
      status: "active",
      device: "karpathy",
      harness: "claude-code",
      agentUrl: buildAgentUrl("claude-code:sess-art-1"),
    });

    // Within TTL: served from cache without a second network request.
    nowMs += 10_000;
    const cached = await reporter.lookupAgents(["claude-code:sess-art-1"]);
    expect(calls).toBe(1);
    expect(cached.get("claude-code:sess-art-1")?.status).toBe("active");

    // Past TTL: refreshes from Agents service.
    nowMs += 10_000;
    const refreshed = await reporter.lookupAgents(["claude-code:sess-art-1"]);
    expect(calls).toBe(2);
    expect(refreshed.get("claude-code:sess-art-1")?.status).toBe("idle");
  });

  it("lookupAgents fails open when Agents service is unreachable", async () => {
    const errors: string[] = [];
    const reporter = createArtifactsAgentsReporter({
      baseUrl: "https://agents.example.test",
      fetch: () => Promise.reject(new Error("connect ECONNREFUSED")),
      onError: (error) => {
        errors.push(error.code);
      },
    });

    const result = await reporter.lookupAgents(["claude-code:sess-1"]);
    expect(result.size).toBe(0);
    expect(errors).toEqual(["network"]);
  });

  it("ownerFromActor extracts metadata with workspaceKey device fallback and merges live info", () => {
    const fromMetadata = ownerFromActor({
      key: "codex:s-1",
      kind: "agent",
      name: "Codex",
      workspaceKey: "macbook:/work/repo",
      metadata: {
        harness: "codex",
        hostname: "macbook.local",
        worktree: "/work/repo",
        branch: "artifacts-ui-ux-pass",
      },
    });
    expect(fromMetadata).toEqual({
      key: "codex:s-1",
      kind: "agent",
      name: "Codex",
      harness: "codex",
      device: "macbook.local",
      worktree: "/work/repo",
      branch: "artifacts-ui-ux-pass",
      status: null,
      agentUrl: null,
    });

    const fromWorkspace = ownerFromActor({
      key: "codex:s-2",
      kind: "agent",
      name: "Codex",
      workspaceKey: "karpathy:/srv/monorepo",
      metadata: {},
    });
    expect(fromWorkspace.device).toBe("karpathy");

    const enriched = ownerFromActor(
      {
        key: "codex:s-2",
        kind: "agent",
        name: "Codex",
        workspaceKey: "karpathy:/srv/monorepo",
        metadata: { worktree: "/srv/monorepo", branch: "main" },
      },
      {
        key: "codex:s-2",
        status: "active",
        device: "karpathy",
        harness: "codex",
        agentUrl: "https://agents.tailnet-1a49.ts.net/?agent=codex%3As-2",
      },
    );
    expect(enriched.status).toBe("active");
    expect(enriched.agentUrl).toBe(
      "https://agents.tailnet-1a49.ts.net/?agent=codex%3As-2",
    );
    expect(enriched.harness).toBe("codex");
  });

  it("resolveBoardOwners skips human lookups and fails open when Agents lookup throws", async () => {
    const rows: BoardOwnerRow[] = [
      {
        boardId: "b-1",
        key: "claude-code:sess-1",
        kind: "agent",
        name: "Claude",
        workspaceKey: "karpathy:/repo",
        metadata: {
          harness: "claude-code",
          machineId: "karpathy",
          worktree: "/repo",
          branch: "feat/test",
        },
      },
      {
        boardId: "b-2",
        key: "human:jerred",
        kind: "human",
        name: "Jerred",
        workspaceKey: null,
        metadata: {},
      },
    ];

    const requestedKeys: string[][] = [];
    const throwingAgents = {
      enabled: true,
      recordArtifactPublished:
        NOOP_ARTIFACTS_AGENTS_REPORTER.recordArtifactPublished,
      lookupAgents: (keys: readonly string[]) => {
        requestedKeys.push([...keys]);
        return Promise.reject(new Error("boom"));
      },
    };

    const owners = await resolveBoardOwners(rows, throwingAgents);
    expect(requestedKeys).toEqual([["claude-code:sess-1"]]);
    expect(owners.get("b-1")).toEqual({
      key: "claude-code:sess-1",
      kind: "agent",
      name: "Claude",
      harness: "claude-code",
      device: "karpathy",
      worktree: "/repo",
      branch: "feat/test",
      status: null,
      agentUrl: null,
    });
    expect(owners.get("b-2")?.kind).toBe("human");
  });
});
