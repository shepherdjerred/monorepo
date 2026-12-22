import { createHash } from "node:crypto";
import { AgentsRegistryClient } from "@shepherdjerred/agent-identity/client";
import { AgentsClient } from "@shepherdjerred/toolkit/lib/agent/client.ts";
import { describe, expect, it } from "vitest";
import {
  AgentPlanContentOutputSchema,
  AgentPlanSchema,
  AgentProfileSchema,
  AgentTranscriptOutputSchema,
  DiscoverAgentsOutputSchema,
  HeartbeatBatchOutputSchema,
  LinksByRefOutputSchema,
  MarkWorktreeRemovedOutputSchema,
  RegisterAgentOutputSchema,
  ResolveTargetOutputSchema,
} from "#shared/contract.ts";
import {
  PLAN_BLOB_PREFIX,
  createMemoryArchive,
} from "#infrastructure/plan-store.ts";
import { InMemoryAgentsRepository } from "#infrastructure/in-memory-repository.ts";
import { createAgentsServer } from "#server/app.ts";
import { TrpcResultSchema } from "#server/trpc-result.ts";
import { DEFAULT_HUB_PUBLIC_ORIGIN, loadAgentsConfig } from "#server/config.ts";
import { seedFixtureData } from "#server/fixture-seed.ts";

const TEST_TIME = new Date("2026-12-06T20:00:00.000Z");
const TOKENS = {
  hub: "hub-secret-token",
  device: "device-secret-token",
  service: "service-secret-token",
  scheduler: "scheduler-secret-token",
} as const;

async function trpcQuery(
  app: ReturnType<typeof createAgentsServer>["app"],
  procedure: string,
  input?: unknown,
  token?: string,
) {
  const qs =
    input === undefined
      ? ""
      : `?input=${encodeURIComponent(JSON.stringify(input))}`;
  const headers = new Headers();
  if (token !== undefined) headers.set("Authorization", `Bearer ${token}`);
  const response = await app.request(`/trpc/${procedure}${qs}`, { headers });
  const body = TrpcResultSchema.parse(await response.json());
  return {
    status: response.status,
    data: body.result?.data,
    error: body.error,
  };
}

async function trpcMutate(
  app: ReturnType<typeof createAgentsServer>["app"],
  procedure: string,
  input: unknown,
  token?: string,
) {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (token !== undefined) headers.set("Authorization", `Bearer ${token}`);
  const response = await app.request(`/trpc/${procedure}`, {
    method: "POST",
    headers,
    body: JSON.stringify(input),
  });
  const body = TrpcResultSchema.parse(await response.json());
  return {
    status: response.status,
    data: body.result?.data,
    error: body.error,
  };
}

describe("config loading", () => {
  it("fails fast without AGENTS_DATABASE_URL unless fixture mode is enabled", () => {
    expect(() => loadAgentsConfig({})).toThrow(/AGENTS_DATABASE_URL/u);
    const fixtureConfig = loadAgentsConfig({}, { fixtureMode: true });
    expect(fixtureConfig.fixtureMode).toBe(true);
    expect(fixtureConfig.port).toBe(7460);
    expect(fixtureConfig.hubPublicOrigin).toBe(DEFAULT_HUB_PUBLIC_ORIGIN);

    const customOriginConfig = loadAgentsConfig(
      { HUB_PUBLIC_ORIGIN: "https://hub.example.ts.net///" },
      { fixtureMode: true },
    );
    expect(customOriginConfig.hubPublicOrigin).toBe(
      "https://hub.example.ts.net",
    );
  });

  it("parses AGENTS_* bearer tokens and rejects duplicates", () => {
    const cfg = loadAgentsConfig({
      AGENTS_DATABASE_URL: "postgres://postgres@127.0.0.1:5432/agents",
      AGENTS_HUB_TOKEN: "t-hub",
      AGENTS_DEVICE_TOKEN: "t-device",
      AGENTS_SERVICE_TOKEN: "t-service",
      AGENTS_SCHEDULER_TOKEN: "t-scheduler",
    });
    expect(cfg.tokens).toEqual({
      hub: "t-hub",
      device: "t-device",
      service: "t-service",
      scheduler: "t-scheduler",
    });

    expect(() =>
      loadAgentsConfig({
        AGENTS_DATABASE_URL: "postgres://postgres@127.0.0.1:5432/agents",
        AGENTS_HUB_TOKEN: "same",
        AGENTS_DEVICE_TOKEN: "same",
      }),
    ).toThrow(/distinct/u);
  });
});

describe("Agents server health, metrics, wire client, and auth", () => {
  it("serves /healthz, /readyz, and Prometheus /metrics gauges", async () => {
    const repository = new InMemoryAgentsRepository();
    const { archive } = await seedFixtureData(repository, TEST_TIME);
    const server = createAgentsServer({
      repository,
      archive,
      now: () => TEST_TIME,
      enforceAuth: false,
    });

    const healthRes = await server.app.request("/healthz");
    const readyRes = await server.app.request("/readyz");
    expect(healthRes.status).toBe(200);
    expect(readyRes.status).toBe(200);

    const metricsRes = await server.app.request("/metrics");
    expect(metricsRes.status).toBe(200);
    const metrics = await metricsRes.text();
    expect(metrics).toContain('agents_active_total{service="agents"} 2');
    expect(metrics).toContain('agents_stale_total{service="agents"} 1');
  });

  it("leaves an active agent unchanged through create-only registration on the wire", async () => {
    const repository = new InMemoryAgentsRepository();
    const server = createAgentsServer({
      repository,
      tokens: TOKENS,
      now: () => TEST_TIME,
    });
    const agent = {
      key: "codex:wire-create-only",
      kind: "agent" as const,
      name: "Live",
      metadata: {},
    };
    const first = await trpcMutate(
      server.app,
      "agents.register",
      { agent, status: "active" },
      TOKENS.service,
    );
    expect(first.status).toBe(200);
    const client = new AgentsClient({
      baseUrl: "http://agents.local",
      token: TOKENS.service,
      fetch: (input, init) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        return Promise.resolve(server.app.request(url, init));
      },
    });
    const result = await client.register({
      agent: { ...agent, name: "Historical" },
      status: "ended",
      createOnly: true,
    });
    expect(result).toMatchObject({
      created: false,
      snapshotRecorded: false,
      agent: { name: "Live", status: "active" },
    });
  });

  it("is wire-compatible with AgentsRegistryClient for all canonical push procedures", async () => {
    const repository = new InMemoryAgentsRepository();
    const server = createAgentsServer({
      repository,
      tokens: TOKENS,
      now: () => TEST_TIME,
    });

    const client = new AgentsRegistryClient({
      baseUrl: "http://agents.local",
      token: TOKENS.service,
      fetch: (input, init) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        return Promise.resolve(server.app.request(url, init));
      },
    });

    const registered = RegisterAgentOutputSchema.parse(
      await client.registerAgent({
        agent: {
          key: "claude-code:wire-test-1",
          kind: "agent",
          name: "Wire Test Agent",
          metadata: {
            harness: "claude-code",
            model: "claude-opus-4-6",
            hostname: "macbook",
            machineId: "macbook-m4",
            branch: "feat/wire",
          },
        },
        links: [
          {
            kind: "tracker_issue",
            ref: "AI-900",
            title: "Wire compatibility test",
          },
        ],
      }),
    );
    expect(registered.created).toBe(true);
    expect(registered.linksUpserted).toBe(1);

    await client.upsertLinks({
      agentKey: "claude-code:wire-test-1",
      links: [{ kind: "pr", ref: "shepherdjerred/monorepo#7777" }],
    });

    await client.reportWorktree({
      machineId: "macbook-m4",
      hostname: "macbook",
      path: "/Users/jerred/.herdr/worktrees/monorepo/wire-test",
      repo: "shepherdjerred/monorepo",
      branch: "feat/wire",
      agentKey: "claude-code:wire-test-1",
    });

    const removed = MarkWorktreeRemovedOutputSchema.parse(
      await client.markWorktreeRemoved({
        machineId: "macbook-m4",
        path: "/Users/jerred/.herdr/worktrees/monorepo/wire-test",
      }),
    );
    expect(removed.removedCount).toBe(1);

    const resolvedRes = await trpcQuery(
      server.app,
      "agents.resolveTarget",
      { target: "#7777" },
      TOKENS.hub,
    );
    expect(resolvedRes.status).toBe(200);
    const resolved = ResolveTargetOutputSchema.parse(resolvedRes.data);
    expect(resolved.primaryAgent?.key).toBe("claude-code:wire-test-1");
  });

  it("enforces bearer scopes on tRPC procedures", async () => {
    const repository = new InMemoryAgentsRepository();
    const server = createAgentsServer({
      repository,
      tokens: TOKENS,
      now: () => TEST_TIME,
    });

    const anonRes = await trpcQuery(server.app, "agents.list");
    const hubReadRes = await trpcQuery(
      server.app,
      "agents.list",
      undefined,
      TOKENS.hub,
    );
    const hubWriteRes = await trpcMutate(
      server.app,
      "agents.end",
      { agentKey: "claude-code:nope" },
      TOKENS.hub,
    );
    const sweepRes = await trpcMutate(
      server.app,
      "ops.sweepStale",
      { staleAfterSeconds: 300 },
      TOKENS.scheduler,
    );
    expect(anonRes.status).toBe(401);
    expect(hubReadRes.status).toBe(200);
    expect(hubWriteRes.status).toBe(403);
    expect(sweepRes.status).toBe(200);
  });
});

describe("Legacy standalone browser redirects", () => {
  it("redirects /, /a/:key, and /archive to canonical Hub /agents with 302 and preserves query strings", async () => {
    const repository = new InMemoryAgentsRepository();
    const server = createAgentsServer({
      repository,
      tokens: TOKENS,
      now: () => TEST_TIME,
    });

    const rootRes = await server.app.request("/");
    expect(rootRes.status).toBe(302);
    expect(rootRes.headers.get("location")).toBe(
      `${DEFAULT_HUB_PUBLIC_ORIGIN}/agents`,
    );

    const rootWithQuery = await server.app.request(
      "/?scope=all&machine=macbook",
    );
    expect(rootWithQuery.status).toBe(302);
    expect(rootWithQuery.headers.get("location")).toBe(
      `${DEFAULT_HUB_PUBLIC_ORIGIN}/agents?scope=all&machine=macbook`,
    );

    const detailRes = await server.app.request(
      "/a/claude-code%3Asess-macbook-registry-01?tab=links",
    );
    expect(detailRes.status).toBe(302);
    expect(detailRes.headers.get("location")).toBe(
      `${DEFAULT_HUB_PUBLIC_ORIGIN}/agents/claude-code%3Asess-macbook-registry-01?tab=links`,
    );

    const rawDetailRes = await server.app.request(
      "/a/claude-code:sess-macbook-registry-01",
    );
    expect(rawDetailRes.status).toBe(302);
    expect(rawDetailRes.headers.get("location")).toBe(
      `${DEFAULT_HUB_PUBLIC_ORIGIN}/agents/claude-code%3Asess-macbook-registry-01`,
    );

    const archiveRes = await server.app.request("/archive?q=registry");
    expect(archiveRes.status).toBe(302);
    expect(archiveRes.headers.get("location")).toBe(
      `${DEFAULT_HUB_PUBLIC_ORIGIN}/agents/archive?q=registry`,
    );

    const customOriginServer = createAgentsServer({
      repository,
      hubPublicOrigin: "https://hub.staging.ts.net/",
      now: () => TEST_TIME,
      enforceAuth: false,
    });
    const customRes = await customOriginServer.app.request("/archive");
    expect(customRes.status).toBe(302);
    expect(customRes.headers.get("location")).toBe(
      "https://hub.staging.ts.net/agents/archive",
    );
  });
});

describe("Agents server discovery, transcripts, plans, and heartbeats", () => {
  it("supports heartbeatBatch, vanished terminals, discover, transcript, and planContent", async () => {
    const repository = new InMemoryAgentsRepository();
    await seedFixtureData(repository, TEST_TIME);

    const planMarkdown = "# Stored Plan\n\nVerified end-to-end.";
    const planKey = `${PLAN_BLOB_PREFIX}macbook/stored-plan.md`;

    const combinedArchive = createMemoryArchive({
      planContents: new Map([[planKey, planMarkdown]]),
      transcripts: [
        {
          sessionId: "sess-macbook-registry-01",
          source: "claude-mirror",
          title: "Registry rollout transcript",
          workspace: "/repo",
          createdAt: TEST_TIME.toISOString(),
          updatedAt: TEST_TIME.toISOString(),
          messages: [
            {
              role: "user",
              text: "Verify stored plans and registry routes",
              timestamp: TEST_TIME.toISOString(),
            },
          ],
        },
      ],
    });

    const server = createAgentsServer({
      repository,
      archive: combinedArchive,
      tokens: TOKENS,
      now: () => TEST_TIME,
    });

    const upsertedPlanRes = await trpcMutate(
      server.app,
      "plans.upsert",
      {
        agentKey: "claude-code:sess-macbook-registry-01",
        title: "Stored Plan",
        sourcePath: "/Users/jerred/.claude/plans/stored-plan.md",
        s3Key: planKey,
        sha256: createHash("sha256").update(planMarkdown).digest("hex"),
        bytes: Buffer.byteLength(planMarkdown, "utf8"),
      },
      TOKENS.device,
    );
    expect(upsertedPlanRes.status).toBe(200);
    const plan = AgentPlanSchema.parse(upsertedPlanRes.data);

    const planContentRes = await trpcQuery(
      server.app,
      "agents.planContent",
      { planId: plan.id },
      TOKENS.hub,
    );
    expect(planContentRes.status).toBe(200);
    expect(
      AgentPlanContentOutputSchema.parse(planContentRes.data).content,
    ).toBe(planMarkdown);

    const transcriptRes = await trpcQuery(
      server.app,
      "agents.transcript",
      { agentKey: "claude-code:sess-macbook-registry-01" },
      TOKENS.hub,
    );
    expect(transcriptRes.status).toBe(200);
    expect(AgentTranscriptOutputSchema.parse(transcriptRes.data).found).toBe(
      true,
    );

    const discoveredRes = await trpcQuery(
      server.app,
      "agents.discover",
      { query: "stored" },
      TOKENS.hub,
    );
    expect(discoveredRes.status).toBe(200);
    const discovered = DiscoverAgentsOutputSchema.parse(discoveredRes.data);
    const kinds = discovered.hits.map((hit) => hit.kind);
    expect(kinds).toContain("plan");
    expect(kinds).toContain("transcript");
    expect(
      discovered.hits.find((hit) => hit.kind === "transcript")?.agentKey,
    ).toBe("claude-code:sess-macbook-registry-01");

    const byRefRes = await trpcQuery(
      server.app,
      "links.byRef",
      { kind: "pr", refId: "shepherdjerred/monorepo#5201" },
      TOKENS.hub,
    );
    expect(byRefRes.status).toBe(200);
    const byRef = LinksByRefOutputSchema.parse(byRefRes.data);
    expect(byRef.links).toHaveLength(1);
    expect(byRef.derivedLinks).toHaveLength(1);
    expect(byRef.derivedLinks[0]?.kind).toBe("delivery");

    const batchRes = await trpcMutate(
      server.app,
      "agents.heartbeatBatch",
      {
        entries: [
          {
            agent: {
              key: "codex:sess-karpathy-backend-02",
              kind: "agent",
              name: "Agents Backend Implementer",
              metadata: { model: "gpt-5.4-codex", effort: "xhigh" },
            },
            terminalState: "thinking",
          },
        ],
        vanishedTerminals: [{ herdrCoreId: "macbook", hcTerminal: "t12" }],
      },
      TOKENS.device,
    );
    expect(batchRes.status).toBe(200);
    expect(HeartbeatBatchOutputSchema.parse(batchRes.data).endedKeys).toEqual([
      "claude-code:sess-macbook-registry-01",
    ]);

    const profileRes = await trpcQuery(
      server.app,
      "agents.byKey",
      { key: "claude-code:sess-macbook-registry-01" },
      TOKENS.hub,
    );
    const profile = AgentProfileSchema.parse(profileRes.data);
    expect(profile.agent.status).toBe("ended");
    expect(profile.agent.exitReason).toBe("terminal_vanished");
    expect(profile.priority?.ended).toBe(true);
    expect(profile.priority?.priority).toBeNull();
  });
});

describe("Herdr priority HTTP routes and historical plans", () => {
  it("enforces bearer auth and optimistic concurrency on /v1/priorities routes", async () => {
    const repository = new InMemoryAgentsRepository();
    const server = createAgentsServer({
      repository,
      tokens: TOKENS,
      now: () => TEST_TIME,
    });

    const call = (
      path: string,
      scope?: keyof typeof TOKENS,
      method = "GET",
      body?: unknown,
    ) => {
      const headers = new Headers();
      if (scope !== undefined) {
        headers.set("Authorization", `Bearer ${TOKENS[scope]}`);
      }
      return server.app.request(path, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    };

    const unauth = await call("/v1/priorities");
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("WWW-Authenticate")).toBe(
      'Bearer realm="Agents"',
    );

    const hubGetPriority = await call("/v1/priorities/core1/t1", "hub");
    const hubPutPriority = await call("/v1/priorities/core1/t1", "hub", "PUT", {
      priority: "p0",
    });
    expect(hubGetPriority.status).toBe(200);
    expect(hubPutPriority.status).toBe(403);

    const put1 = await call("/v1/priorities/core1/t1", "device", "PUT", {
      priority: "p0",
      title: "Main",
    });
    expect(put1.status).toBe(200);
    const putConflict = await call("/v1/priorities/core1/t1", "device", "PUT", {
      priority: "p1",
      expectedRevision: 0,
    });
    expect(putConflict.status).toBe(409);

    const imp = await call("/v1/priorities/import", "device", "PUT", {
      source: "other",
      priorities: [
        { coreId: "core1", terminalId: "t1", priority: "p4" },
        { coreId: "core1", terminalId: "t2", priority: "p2" },
      ],
    });
    expect(imp.status).toBe(200);
    expect(await imp.json()).toEqual({ version: 1, imported: 1 });

    const listRes = await call("/v1/priorities", "hub");
    expect(listRes.status).toBe(200);
    expect(listRes.headers.get("Cache-Control")).toBe("no-store");
  });

  it("auto-registers an ended agent stub on plans.upsert and returns batched countsByKey on agents.list", async () => {
    const repository = new InMemoryAgentsRepository();
    const server = createAgentsServer({
      repository,
      tokens: TOKENS,
      now: () => TEST_TIME,
    });

    const planKey = "antigravity:historical-plan-session";
    const upsertRes = await server.app.request("/trpc/plans.upsert", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TOKENS.device}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        agentKey: planKey,
        title: "Historical Plan",
        sourcePath: "/Users/jerred/.gemini/brain/historical/plan.md",
        machineId: "macbook-m4",
        s3Key: "plans/v1/macbook-m4/historical.md",
        sha256: "b".repeat(64),
        bytes: 128,
      }),
    });
    expect(upsertRes.status).toBe(200);

    const listed = await repository.listAgents({ limit: 20 });
    const stub = listed.items.find((item) => item.key === planKey);
    expect(stub?.status).toBe("ended");
    expect(stub?.harness).toBe("antigravity");
    expect(listed.countsByKey[planKey]?.plans).toBe(1);
  });
});
