import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  AgentsRegistryError,
  type FetchLike,
} from "@shepherdjerred/agent-identity/client";
import { afterEach, describe, expect, test } from "vitest";
import { resolveAgentsClientConfig } from "#lib/agent/client-config.ts";
import { AgentsClient, DEFAULT_AGENTS_API_URL } from "#lib/agent/client.ts";
import { resolveBrimServiceUrl } from "#lib/brim/shared.ts";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

const SAMPLE_AGENT = {
  id: "11111111-1111-4111-8111-111111111111",
  key: "codex:sess-1",
  kind: "agent" as const,
  name: "codex",
  parentKey: null,
  launchId: "launch-1",
  hostname: "karpathy.local",
  machineId: "karpathy",
  platform: "darwin",
  harness: "codex",
  harnessVersion: "0.42.0",
  executable: null,
  model: "gpt-5.4",
  effort: "high",
  sessionId: "sess-1",
  sessionFile: "/tmp/rollout.jsonl",
  sessionLink: null,
  brimSessionId: null,
  costProvenance: null,
  herdrCoreId: "karpathy",
  hcTerminal: "t5d",
  hcAddress: "karpathy/t5d",
  herdrSpace: "sp-1",
  herdrSpaceName: "monorepo",
  herdrTab: "tb-1",
  herdrTabName: "main",
  herdrPane: "p-1",
  status: "active" as const,
  terminalState: "working",
  startedAt: "2026-12-06T00:00:00.000Z",
  lastHeartbeatAt: "2026-12-06T00:05:00.000Z",
  lastActivityAt: "2026-12-06T00:05:00.000Z",
  endedAt: null,
  exitReason: null,
  seenCount: 3,
  firstMetadata: {},
  metadata: {},
  createdAt: "2026-12-06T00:00:00.000Z",
  updatedAt: "2026-12-06T00:05:00.000Z",
};

const SAMPLE_LINK = {
  id: "22222222-2222-4222-8222-222222222222",
  agentId: SAMPLE_AGENT.id,
  kind: "pr" as const,
  role: "creator",
  refId: "shepherdjerred/monorepo#450",
  title: "Central Agent Registry",
  url: "https://github.com/shepherdjerred/monorepo/pull/450",
  status: "open",
  viaLinkId: null,
  metadata: {},
  createdAt: "2026-12-06T00:01:00.000Z",
  updatedAt: "2026-12-06T00:01:00.000Z",
};

const SAMPLE_WORKTREE = {
  id: "33333333-3333-4333-8333-333333333333",
  agentId: SAMPLE_AGENT.id,
  agentKey: SAMPLE_AGENT.key,
  hostname: "karpathy.local",
  machineId: "karpathy",
  path: "/Users/jerred/.herdr/worktrees/monorepo/central-agent-registry",
  repo: "shepherdjerred/monorepo",
  branch: "feat/central-agent-registry",
  headSha: "abcdef123456",
  dirty: false,
  createdByAgent: true,
  isHerdrPool: false,
  status: "active" as const,
  firstSeenAt: "2026-12-06T00:00:00.000Z",
  lastSeenAt: "2026-12-06T00:05:00.000Z",
  removedAt: null,
};

const SAMPLE_PLAN = {
  id: "44444444-4444-4444-8444-444444444444",
  agentId: SAMPLE_AGENT.id,
  agentKey: SAMPLE_AGENT.key,
  title: "Implementation Plan",
  sourcePath: "/Users/jerred/.claude/plans/registry.md",
  machineId: "karpathy",
  artifactId: null,
  artifactUrl: null,
  s3Key: `plans/v1/karpathy/codex:sess-1/${"a".repeat(64)}.md.age`,
  sha256: "a".repeat(64),
  bytes: 128,
  createdAt: "2026-12-06T00:02:00.000Z",
  updatedAt: "2026-12-06T00:02:00.000Z",
};

const FIXTURE_RESPONSES: Record<string, unknown> = {
  "agents.register": {
    agent: SAMPLE_AGENT,
    created: true,
    snapshotRecorded: true,
    linksUpserted: 1,
  },
  "agents.heartbeatBatch": {
    processed: 1,
    endedKeys: [],
    snapshotsRecorded: 1,
  },
  "agents.end": { ...SAMPLE_AGENT, status: "ended" },
  "agents.list": { items: [SAMPLE_AGENT], nextCursor: null, total: 1 },
  "agents.discover": {
    query: "registry",
    hits: [
      {
        kind: "active_agent",
        id: SAMPLE_AGENT.id,
        title: SAMPLE_AGENT.key,
        subtitle: "karpathy",
        agentKey: SAMPLE_AGENT.key,
        ref: null,
        url: null,
        excerpt: null,
        timestamp: SAMPLE_AGENT.lastHeartbeatAt,
        score: 100,
      },
    ],
  },
  "agents.byKey": {
    agent: SAMPLE_AGENT,
    worktrees: [SAMPLE_WORKTREE],
    links: [SAMPLE_LINK],
    linksByKind: { pr: [SAMPLE_LINK] },
    plans: [SAMPLE_PLAN],
    children: [],
    snapshots: [],
    priority: null,
  },
  "agents.ownership": {
    agent: SAMPLE_AGENT,
    root: SAMPLE_AGENT,
    rootLive: true,
    children: [],
    worktrees: [SAMPLE_WORKTREE],
    links: [{ ...SAMPLE_LINK, agentKey: SAMPLE_AGENT.key }],
  },
  "agents.orphans": {
    kind: "pr" as const,
    items: [
      {
        refId: SAMPLE_LINK.refId,
        title: SAMPLE_LINK.title,
        url: SAMPLE_LINK.url,
        status: SAMPLE_LINK.status,
        agentKeys: [SAMPLE_AGENT.key],
        rootKeys: [SAMPLE_AGENT.key],
      },
    ],
  },
  "agents.resolveTarget": {
    parsed: { kind: "tracker_issue", refId: "AI-42" },
    agents: [SAMPLE_AGENT],
    primaryAgent: SAMPLE_AGENT,
    matchedVia: "tracker_issue",
  },
  "agents.transcript": {
    found: true,
    session: {
      id: 1,
      source: "codex",
      sourceId: "sess-1",
      title: "Registry session",
      workspace: "/repo",
      createdAt: "2026-12-06T00:00:00.000Z",
      updatedAt: "2026-12-06T00:05:00.000Z",
    },
    messages: [
      {
        role: "user",
        text: "build registry",
        timestamp: "2026-12-06T00:00:01.000Z",
      },
    ],
    totalMessages: 1,
    warnings: [],
  },
  "agents.planContent": {
    plan: SAMPLE_PLAN,
    content: "# Implementation Plan\n",
    encoding: "utf8",
  },
  "agents.upsertLinks": { agentKey: SAMPLE_AGENT.key, links: [SAMPLE_LINK] },
  "links.byRef": {
    links: [{ ...SAMPLE_LINK, agent: SAMPLE_AGENT }],
    derivedLinks: [],
  },
  "worktrees.report": SAMPLE_WORKTREE,
  "worktrees.markRemoved": { removedCount: 1 },
  "worktrees.list": { items: [SAMPLE_WORKTREE] },
  "plans.upsert": SAMPLE_PLAN,
  "plans.list": { items: [SAMPLE_PLAN] },
};

type RecordedCall = {
  readonly url: string;
  readonly method: string;
  readonly auth: string | null;
  readonly body: unknown;
};

function createFixtureClient(): {
  readonly client: AgentsClient;
  readonly calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const fetchStub: FetchLike = async (input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const parsedUrl = new URL(url);
    const procedure = parsedUrl.pathname.replace(/^\/trpc\//u, "");
    const headers = new Headers(init?.headers);
    const queryInput = parsedUrl.searchParams.get("input");
    const body =
      typeof init?.body === "string"
        ? JSON.parse(init.body)
        : queryInput === null
          ? undefined
          : JSON.parse(queryInput);
    calls.push({
      url,
      method: init?.method ?? "GET",
      auth: headers.get("authorization"),
      body,
    });
    return Response.json({ result: { data: FIXTURE_RESPONSES[procedure] } });
  };
  const client = new AgentsClient({
    baseUrl: "https://agents.example.test",
    token: "dev-token-123",
    fetch: fetchStub,
  });
  return { client, calls };
}

describe("AgentsClient", () => {
  test("sends create-only registration without extended links", async () => {
    const { client, calls } = createFixtureClient();
    await client.register({
      agent: {
        key: SAMPLE_AGENT.key,
        kind: "agent",
        name: "codex",
        metadata: {},
      },
      status: "ended",
      createOnly: true,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body).toMatchObject({ createOnly: true, status: "ended" });
  });

  test("executes all mutation procedures with auth headers", async () => {
    const { client, calls } = createFixtureClient();
    const envelope = {
      key: SAMPLE_AGENT.key,
      kind: "agent" as const,
      name: "codex",
      metadata: { harness: "codex", sessionId: "sess-1" },
    };

    const reg = await client.register({ agent: envelope });
    expect(reg.created).toBe(true);
    const hb = await client.heartbeatBatch({ entries: [{ agent: envelope }] });
    expect(hb.processed).toBe(1);
    const ended = await client.end({ agentKey: SAMPLE_AGENT.key });
    expect(ended.status).toBe("ended");
    const upsertedLinks = await client.upsertLinks({
      agentKey: SAMPLE_AGENT.key,
      links: [{ kind: "pr", ref: "shepherdjerred/monorepo#450" }],
    });
    expect(upsertedLinks.links).toHaveLength(1);
    const wt = await client.reportWorktree({
      machineId: "karpathy",
      path: SAMPLE_WORKTREE.path,
      agentKey: SAMPLE_AGENT.key,
    });
    expect(wt.path).toBe(SAMPLE_WORKTREE.path);
    const removed = await client.markWorktreeRemoved({
      machineId: "karpathy",
      path: SAMPLE_WORKTREE.path,
    });
    expect(removed.removedCount).toBe(1);
    const plan = await client.upsertPlan({
      agentKey: SAMPLE_AGENT.key,
      title: SAMPLE_PLAN.title,
      sourcePath: SAMPLE_PLAN.sourcePath,
      machineId: "karpathy",
      s3Key: SAMPLE_PLAN.s3Key,
      sha256: SAMPLE_PLAN.sha256,
      bytes: SAMPLE_PLAN.bytes,
    });
    expect(plan.id).toBe(SAMPLE_PLAN.id);

    expect(calls).toHaveLength(7);
    for (const call of calls) {
      expect(call.method).toBe("POST");
      expect(call.auth).toBe("Bearer dev-token-123");
    }
  });

  test("executes all query procedures with encoded input and auth headers", async () => {
    const { client, calls } = createFixtureClient();

    const listed = await client.list({ activeOnly: true });
    expect(listed.total).toBe(1);
    const discovered = await client.discover({ query: "registry" });
    expect(discovered.hits).toHaveLength(1);
    const profile = await client.byKey({ key: SAMPLE_AGENT.key });
    expect(profile.agent.key).toBe(SAMPLE_AGENT.key);
    const ownership = await client.ownership({ key: SAMPLE_AGENT.key });
    expect(ownership.rootLive).toBe(true);
    const orphans = await client.orphans({ kind: "pr", limit: 10 });
    expect(orphans.kind).toBe("pr");
    const resolved = await client.resolveTarget({ target: "AI-42" });
    expect(resolved.primaryAgent?.key).toBe(SAMPLE_AGENT.key);
    const transcript = await client.transcript({ agentKey: SAMPLE_AGENT.key });
    expect(transcript.messages).toHaveLength(1);
    const planContent = await client.planContent({ planId: SAMPLE_PLAN.id });
    expect(planContent.content).toContain("Implementation Plan");
    const links = await client.linksByRef({
      kind: "pr",
      refId: "shepherdjerred/monorepo#450",
    });
    expect(links.links).toHaveLength(1);
    const worktrees = await client.listWorktrees({ machineId: "karpathy" });
    expect(worktrees.items).toHaveLength(1);
    const plans = await client.listPlans({ agentKey: SAMPLE_AGENT.key });
    expect(plans.items).toHaveLength(1);

    expect(calls).toHaveLength(11);
    const orphansCall = calls.find((call) =>
      call.url.includes("/agents.orphans"),
    );
    expect(orphansCall?.body).toMatchObject({ kind: "pr", limit: 10 });
    for (const call of calls) {
      expect(call.method).toBe("GET");
      expect(call.auth).toBe("Bearer dev-token-123");
    }
    const listCall = calls.find((c) => c.url.includes("/agents.list"));
    expect(listCall?.body).toMatchObject({ activeOnly: true });
  });

  test("surfaces structured tRPC errors as AgentsRegistryError", async () => {
    const client = new AgentsClient({
      baseUrl: "https://agents.example.test",
      fetch: async () =>
        Response.json(
          {
            error: {
              message: "Agent not found: codex:missing",
              data: { code: "NOT_FOUND", httpStatus: 404 },
            },
          },
          { status: 404 },
        ),
    });

    await expect(client.byKey({ key: "codex:missing" })).rejects.toThrow(
      AgentsRegistryError,
    );
    try {
      await client.byKey({ key: "codex:missing" });
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(AgentsRegistryError);
      if (error instanceof AgentsRegistryError) {
        expect(error.code).toBe("trpc");
        expect(error.trpcCode).toBe("NOT_FOUND");
        expect(error.status).toBe(404);
      }
    }
  });
});

describe("URL & credential resolution", () => {
  test("resolveAgentsClientConfig prefers AGENTS_API_URL -> config -> default", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "agents-cfg-"));
    tempDirs.push(dir);
    const configPath = path.join(dir, "config.toml");
    await writeFile(
      configPath,
      '[agents.api]\nurl = "https://cfg.example.test"\n',
    );

    const fromEnv = await resolveAgentsClientConfig({
      environment: {
        AGENTS_API_URL: "https://env.example.test",
        AGENTS_DEVICE_TOKEN: "tok-agents",
      },
      configPath,
      resolveBrokerToken: false,
    });
    expect(fromEnv).toEqual({
      baseUrl: "https://env.example.test",
      token: "tok-agents",
    });

    const fromConfig = await resolveAgentsClientConfig({
      environment: { BRIM_DEVICE_TOKEN: "tok-brim" },
      configPath,
      resolveBrokerToken: false,
    });
    expect(fromConfig).toEqual({
      baseUrl: "https://cfg.example.test",
      token: "tok-brim",
    });

    const missingConfig = path.join(dir, "missing.toml");
    const fromDefault = await resolveAgentsClientConfig({
      environment: {},
      configPath: missingConfig,
      resolveBrokerToken: false,
    });
    expect(fromDefault).toEqual({
      baseUrl: DEFAULT_AGENTS_API_URL,
      token: undefined,
    });
  });

  test("resolveBrimServiceUrl prefers AGENTS_API_URL ?? BRIM_API_URL ?? brimServiceUrl ?? default", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "brim-url-"));
    tempDirs.push(dir);
    const configPath = path.join(dir, "config.toml");
    await writeFile(
      configPath,
      '[brim.service]\nurl = "https://brim-cfg.example.test"\n',
    );

    await expect(
      resolveBrimServiceUrl({
        environment: {
          AGENTS_API_URL: "https://agents-env.example.test",
          BRIM_API_URL: "https://brim-env.example.test",
        },
        configPath,
      }),
    ).resolves.toBe("https://agents-env.example.test");

    await expect(
      resolveBrimServiceUrl({
        environment: { BRIM_API_URL: "https://brim-env.example.test" },
        configPath,
      }),
    ).resolves.toBe("https://brim-env.example.test");

    await expect(
      resolveBrimServiceUrl({ environment: {}, configPath }),
    ).resolves.toBe("https://brim-cfg.example.test");

    await expect(
      resolveBrimServiceUrl({
        environment: {},
        configPath: path.join(dir, "missing.toml"),
      }),
    ).resolves.toBe("https://agents.tailnet-1a49.ts.net");
  });
});
