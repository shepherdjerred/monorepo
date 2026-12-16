import { createHash } from "node:crypto";
import { AgentsRegistryClient } from "@shepherdjerred/agent-identity/client";
import { AgentsClient } from "@shepherdjerred/toolkit/lib/agent/client.ts";
import { createMemoryObjectStore } from "@shepherdjerred/toolkit/lib/brim/sync/object-store.ts";
import {
  Decrypter,
  Encrypter,
  generateIdentity,
  identityToRecipient,
} from "age-encryption";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  AgentPlanContentOutputSchema,
  AgentPlanSchema,
  AgentProfileSchema,
  AgentTranscriptOutputSchema,
  DiscoverAgentsOutputSchema,
  HeartbeatBatchOutputSchema,
  LinksByRefOutputSchema,
  MacBookPublicationSchema,
  MarkWorktreeRemovedOutputSchema,
  RegisterAgentOutputSchema,
  ResolveTargetOutputSchema,
  type MacBookPublication,
} from "#shared/contract.ts";
import { cocoaSeconds } from "#domain/brim.ts";
import {
  PLAN_BLOB_PREFIX,
  createMemoryBrimArchive,
  readPlanBlob,
} from "#infrastructure/brim-archive.ts";
import { InMemoryAgentsRepository } from "#infrastructure/in-memory-repository.ts";
import { createAgentsServer } from "#server/app.ts";
import { loadAgentsConfig } from "#server/config.ts";
import { seedFixtureData } from "#server/fixture-seed.ts";

const TEST_TIME = new Date("2026-12-06T20:00:00.000Z");
const TOKENS = {
  hub: "hub-secret-token",
  device: "device-secret-token",
  macbook: "macbook-secret-token",
  service: "service-secret-token",
  scheduler: "scheduler-secret-token",
} as const;

const TrpcResultSchema = z.object({
  result: z.object({ data: z.unknown() }).optional(),
  error: z
    .object({
      message: z.string().optional(),
      data: z.object({ code: z.string().optional() }).optional(),
    })
    .optional(),
});

const OverviewHttpSchema = z.object({
  version: z.number(),
  quotas: z.array(z.object({ provider: z.string(), status: z.string() })),
  quotaHistory: z.array(z.unknown()),
});

function samplePublication(now: Date): MacBookPublication {
  const collectedAt = cocoaSeconds(now);
  return {
    version: 1,
    collectedAt,
    quotas: [
      {
        provider: "codex",
        status: "current",
        snapshot: {
          provider: "codex",
          sourceTimestamp: collectedAt,
          windows: [
            {
              id: "5h",
              label: "5-hour",
              kind: { rolling: { durationSeconds: 18_000 } },
              usedPercent: 75,
              resetAt: collectedAt + 1200,
              sourceTimestamp: collectedAt,
            },
          ],
        },
      },
    ],
    billing: [
      {
        platform: "openai",
        status: "current",
        snapshot: {
          platform: "openai",
          workspaceNames: ["Personal"],
          monthlySpend: 12.5,
          projectedSpend: 25,
          sourceTimestamp: collectedAt,
          creditGrants: [],
        },
      },
    ],
    quotaHistory: [
      {
        provider: "codex",
        windowID: "5h",
        label: "5-hour",
        kind: { rolling: { durationSeconds: 18_000 } },
        usedPercent: 75,
        recordedAt: collectedAt,
      },
    ],
  };
}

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
  });

  it("parses AGENTS_* and legacy BRIM_* bearer tokens and rejects duplicates", () => {
    const cfg = loadAgentsConfig({
      AGENTS_DATABASE_URL: "postgres://postgres@127.0.0.1:5432/agents",
      BRIM_HUB_TOKEN: "t-hub",
      BRIM_DEVICE_TOKEN: "t-device",
      BRIM_MACBOOK_PUBLISH_TOKEN: "t-macbook",
      AGENTS_SERVICE_TOKEN: "t-service",
      BRIM_SCHEDULER_TOKEN: "t-scheduler",
    });
    expect(cfg.tokens).toEqual({
      hub: "t-hub",
      device: "t-device",
      macbook: "t-macbook",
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
    expect(metrics).toContain(
      'brim_archive_last_success_timestamp_seconds{service="agents"}',
    );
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
    const macbookRes = await trpcQuery(
      server.app,
      "agents.list",
      undefined,
      TOKENS.macbook,
    );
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
    expect(macbookRes.status).toBe(403);
    expect(hubReadRes.status).toBe(200);
    expect(hubWriteRes.status).toBe(403);
    expect(sweepRes.status).toBe(200);
  });
});

describe("Agents server discovery, transcripts, encrypted plans, and heartbeats", () => {
  it("supports heartbeatBatch, vanished terminals, discover, transcript, and encrypted planContent", async () => {
    const repository = new InMemoryAgentsRepository();
    const { archive: fixtureArchive } = await seedFixtureData(
      repository,
      TEST_TIME,
    );

    const secretIdentity = await generateIdentity();
    const recipient = await identityToRecipient(secretIdentity);
    const encrypter = new Encrypter();
    encrypter.addRecipient(recipient);
    const planMarkdown = "# Encrypted Plan\n\nVerified end-to-end with age.";
    const ciphertext = await encrypter.encrypt(
      Bun.zstdCompressSync(new TextEncoder().encode(planMarkdown)),
    );
    const objectStore = createMemoryObjectStore();
    const encryptedKey = `${PLAN_BLOB_PREFIX}macbook/encrypted-plan.md.age`;
    await objectStore.put(encryptedKey, ciphertext);

    const decrypter = new Decrypter();
    decrypter.addIdentity(secretIdentity);
    const open = async (sealed: Uint8Array) =>
      new Uint8Array(Bun.zstdDecompressSync(await decrypter.decrypt(sealed)));

    expect(await readPlanBlob({ store: objectStore, open }, encryptedKey)).toBe(
      planMarkdown,
    );

    const combinedArchive = createMemoryBrimArchive({
      status: fixtureArchive.status(),
      planStore: { store: objectStore, open },
      transcripts: [
        {
          sessionId: "sess-macbook-registry-01",
          brimSessionId: "brim-sess-macbook-01",
          source: "claude-mirror",
          title: "Registry rollout transcript",
          workspace: "/repo",
          createdAt: TEST_TIME.toISOString(),
          updatedAt: TEST_TIME.toISOString(),
          messages: [
            {
              role: "user",
              text: "Verify encrypted plans and folded Brim routes",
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
        title: "Encrypted Plan",
        sourcePath: "/Users/jerred/.claude/plans/encrypted-plan.md",
        s3Key: encryptedKey,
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
      { query: "encrypted" },
      TOKENS.hub,
    );
    expect(discoveredRes.status).toBe(200);
    const kinds = DiscoverAgentsOutputSchema.parse(discoveredRes.data).hits.map(
      (hit) => hit.kind,
    );
    expect(kinds).toContain("plan");
    expect(kinds).toContain("transcript");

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

describe("Brim HTTP compatibility routes", () => {
  it("matches the Brim publication JSON schema and preserves auth, priorities, history, and sync behavior", async () => {
    expect(
      MacBookPublicationSchema.safeParse(samplePublication(TEST_TIME)).success,
    ).toBe(true);
    expect(z.toJSONSchema(MacBookPublicationSchema)).toHaveProperty(
      "type",
      "object",
    );

    let now = TEST_TIME;
    const repository = new InMemoryAgentsRepository();
    const archiveStatus = {
      lastSuccessfulSyncAt: "2026-12-06T19:55:00.000Z",
      devices: [
        {
          machineId: "macbook",
          displayName: "MacBook",
          lastArchivedAt: "2026-12-06T19:50:00.000Z",
          lastIndexedAt: "2026-12-06T19:55:00.000Z",
        },
      ],
    };
    const onHistoryHttp = vi.fn((request: Request) =>
      Response.json({ rewrittenUrl: request.url }),
    );
    const onRefresh = vi.fn(() => Promise.resolve(archiveStatus));
    const archive = createMemoryBrimArchive({
      status: archiveStatus,
      onHistoryHttp,
      onRefresh,
    });
    const server = createAgentsServer({
      repository,
      archive,
      tokens: TOKENS,
      now: () => now,
    });
    const setIdleTimeout = vi.fn();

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
      return server.app.request(
        path,
        {
          method,
          headers,
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        },
        { peerAddress: null, setIdleTimeout },
      );
    };

    const unauth = await call("/v1/overview");
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("WWW-Authenticate")).toBe('Bearer realm="Brim"');
    const deviceOverview = await call("/v1/overview", "device");
    const hubPublish = await call("/v1/publish/macbook", "hub", "PUT", {});
    const deviceHistory = await call("/v1/history/sessions", "device");
    const hubSync = await call("/internal/v1/sync", "hub", "POST");
    expect(deviceOverview.status).toBe(403);
    expect(hubPublish.status).toBe(403);
    expect(deviceHistory.status).toBe(403);
    expect(hubSync.status).toBe(403);

    const pub = samplePublication(now);
    const publishRes = await call("/v1/publish/macbook", "macbook", "PUT", pub);
    expect(publishRes.status).toBe(200);

    const futurePub = { ...pub, collectedAt: pub.collectedAt + 600 };
    const futureRes = await call(
      "/v1/publish/macbook",
      "macbook",
      "PUT",
      futurePub,
    );
    expect(futureRes.status).toBe(400);

    const overviewRes = await call("/v1/overview", "hub");
    expect(overviewRes.status).toBe(200);
    expect(overviewRes.headers.get("Cache-Control")).toBe("no-store");
    const overviewBody = OverviewHttpSchema.parse(await overviewRes.json());
    expect(overviewBody.version).toBe(1);
    expect(overviewBody.quotas[0]?.status).toBe("current");
    expect(overviewBody.quotaHistory).toHaveLength(1);

    const quotasRes = await call("/v1/quotas", "device");
    expect(quotasRes.status).toBe(200);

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

    const historyRes = await call("/v1/history/sessions?limit=5", "hub");
    expect(historyRes.status).toBe(200);
    expect(historyRes.headers.get("Cache-Control")).toBe("no-store");
    const delegated = onHistoryHttp.mock.calls[0]?.[0];
    expect(delegated?.url).toContain("/v1/sessions?limit=5");
    expect(delegated?.headers.get("Authorization")).toBeNull();

    const syncRes = await call("/internal/v1/sync", "scheduler", "POST");
    expect(syncRes.status).toBe(200);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(setIdleTimeout).toHaveBeenCalledExactlyOnceWith(0);

    now = new Date(TEST_TIME.getTime() + 16 * 60 * 1000);
    const expiredRes = await call(
      "/v1/overview?includeQuotaHistory=false",
      "hub",
    );
    const expiredOverview = OverviewHttpSchema.parse(await expiredRes.json());
    expect(expiredOverview.quotas[0]?.status).toBe("not_reporting");
    expect(expiredOverview.quotaHistory).toHaveLength(0);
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
