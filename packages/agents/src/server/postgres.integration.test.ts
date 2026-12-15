import { createHash } from "node:crypto";
import path from "node:path";
import {
  createEmptyTestDatabase,
  ensureSharedPostgres,
  envWithPostgresBin,
  runCommandAsync,
  type OwnedTestDatabaseHandle,
} from "@shepherdjerred/test-postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cocoaSeconds } from "#domain/brim.ts";
import type { PrismaClient } from "#generated/prisma/client.ts";
import {
  createAgentsDatabase,
  createPrismaAgentsRepository,
} from "#infrastructure/prisma-repository.ts";
import type { AgentsRepository } from "#infrastructure/repository.ts";

const packageRoot = path.resolve(import.meta.dir, "../..");
const T0 = new Date("2026-12-06T20:00:00.000Z");

let dbHandle: OwnedTestDatabaseHandle | undefined;
let prisma: PrismaClient | undefined;
const repositories: AgentsRepository[] = [];

function db(): PrismaClient {
  if (prisma === undefined) throw new Error("database not ready");
  return prisma;
}

function createRepository(): AgentsRepository {
  if (dbHandle === undefined) throw new Error("database not ready");
  const repo = createPrismaAgentsRepository(createAgentsDatabase(dbHandle.url));
  repositories.push(repo);
  return repo;
}

async function clean(): Promise<void> {
  await db().$executeRaw`
    TRUNCATE
      agent_snapshots,
      agent_plans,
      agent_links,
      agent_worktrees,
      herdr_priorities,
      brim_quota_history,
      brim_readings,
      brim_collectors,
      agents
    CASCADE
  `;
}

beforeAll(async () => {
  const shared = ensureSharedPostgres();
  dbHandle = await createEmptyTestDatabase({
    prefix: "tracker",
    kind: "test",
    adminUrl: shared.superUrl,
  });
  const migrate = await runCommandAsync(["bun", "run", "migrate:deploy"], {
    cwd: packageRoot,
    env: envWithPostgresBin({ AGENTS_DATABASE_URL: dbHandle.url }),
  });
  if (migrate.exitCode !== 0) {
    throw new Error(
      `agents prisma migrate deploy failed: ${migrate.stderr || migrate.stdout}`,
    );
  }
  prisma = createAgentsDatabase(dbHandle.url);
});

afterAll(async () => {
  await Promise.all(repositories.map((repo) => repo.close()));
  await prisma?.$disconnect();
  await dbHandle?.drop();
});

describe("PostgreSQL AgentsRepository — agents, snapshots, and pagination", () => {
  it("handles concurrent historical and live registrations for an absent agent", async () => {
    await clean();
    const agent = {
      key: "codex:create-only-race",
      kind: "agent" as const,
      name: "Live",
      metadata: { model: "live" },
    };
    const repo = createRepository();
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        repo.registerAgent(
          index % 2 === 0
            ? { agent, status: "active" }
            : {
                agent: {
                  ...agent,
                  name: "Historical",
                  metadata: { model: "old" },
                },
                status: "ended",
                createOnly: true,
              },
          T0,
        ),
      ),
    );
    expect(results.filter((result) => result.created)).toHaveLength(1);
    expect(new Set(results.map((result) => result.agent.id)).size).toBe(1);
    const profile = await createRepository().getAgentProfile(agent.key);
    expect(profile?.agent).toMatchObject({ status: "active", name: "Live" });
    expect(
      profile?.snapshots.filter(
        (snapshot) => snapshot.eventKind === "registered",
      ),
    ).toHaveLength(1);
  });

  it("creates historical agents only when absent without altering a live agent", async () => {
    await clean();
    const repo = createRepository();
    const agent = {
      key: "codex:create-only",
      kind: "agent" as const,
      name: "Live",
      metadata: { model: "live" },
    };
    const initial = await repo.registerAgent({ agent, status: "active" }, T0);
    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        repo.registerAgent(
          {
            agent: { ...agent, name: "Historical", metadata: { model: "old" } },
            status: "ended",
            createOnly: true,
          },
          new Date(T0.getTime() + 1000),
        ),
      ),
    );
    expect(
      results.every((result) => !result.created && !result.snapshotRecorded),
    ).toBe(true);
    const profile = await repo.getAgentProfile(agent.key);
    expect(profile?.agent).toMatchObject({
      id: initial.agent.id,
      status: "active",
      name: "Live",
    });
    expect(profile?.snapshots).toHaveLength(1);

    const historical = await Promise.all(
      Array.from({ length: 4 }, () =>
        repo.registerAgent(
          {
            agent: { ...agent, key: "codex:historical" },
            status: "ended",
            createOnly: true,
          },
          T0,
        ),
      ),
    );
    expect(historical.filter((result) => result.created)).toHaveLength(1);
    expect(historical.filter((result) => result.snapshotRecorded)).toHaveLength(
      1,
    );
    expect(historical.every((result) => result.agent.status === "ended")).toBe(
      true,
    );
  });

  it("persists agents, records material-diff snapshots, and paginates list queries", async () => {
    await clean();
    const repo = createRepository();

    const first = await repo.registerAgent(
      {
        agent: {
          key: "claude-code:pg-1",
          kind: "agent",
          name: "PG Agent 1",
          metadata: {
            harness: "claude-code",
            model: "claude-opus-4-6",
            effort: "high",
            hostname: "macbook",
            machineId: "macbook-m4",
            branch: "feat/pg",
            herdrCoreId: "macbook",
            hcTerminal: "t10",
            hcAddress: "hc://macbook/t10",
          },
        },
      },
      T0,
    );
    expect(first.created).toBe(true);
    expect(first.snapshotRecorded).toBe(true);

    const t1 = new Date(T0.getTime() + 30_000);
    const same = await repo.registerAgent(
      {
        agent: {
          key: "claude-code:pg-1",
          kind: "agent",
          name: "PG Agent 1",
          metadata: { model: "claude-opus-4-6", effort: "high" },
        },
      },
      t1,
    );
    expect(same.created).toBe(false);
    expect(same.snapshotRecorded).toBe(false);
    expect(same.agent.seenCount).toBe(2);

    const t2 = new Date(T0.getTime() + 60_000);
    const mutated = await repo.registerAgent(
      {
        agent: {
          key: "claude-code:pg-1",
          kind: "agent",
          name: "PG Agent 1",
          metadata: { model: "claude-sonnet-4-6", branch: "feat/pg-v2" },
        },
      },
      t2,
    );
    expect(mutated.snapshotRecorded).toBe(true);

    const profile = await repo.getAgentProfile("claude-code:pg-1");
    expect(profile).not.toBeNull();
    expect(profile?.snapshots.map((snap) => snap.eventKind)).toEqual([
      "metadata_changed",
      "registered",
    ]);

    await repo.registerAgent(
      {
        agent: {
          key: "codex:pg-2",
          kind: "agent",
          name: "PG Agent 2",
          metadata: { parentKey: "claude-code:pg-1", hostname: "karpathy" },
        },
      },
      new Date(T0.getTime() + 90_000),
    );
    const page1 = await repo.listAgents({ limit: 1 });
    expect(page1.total).toBe(2);
    expect(page1.items.map((item) => item.key)).toEqual(["codex:pg-2"]);
    expect(page1.nextCursor).toBe("codex:pg-2");

    const page2 = await repo.listAgents({
      limit: 1,
      cursor: page1.nextCursor ?? undefined,
    });
    expect(page2.items.map((item) => item.key)).toEqual(["claude-code:pg-1"]);
    expect(page2.nextCursor).toBeNull();
  });
});

describe("PostgreSQL AgentsRepository — links, worktrees, plans, and sweeps", () => {
  it("supports transitive delivery links via viaLinkId, worktrees, plans, target resolution, and stale sweeps", async () => {
    await clean();
    const repo = createRepository();

    await repo.registerAgent(
      {
        agent: {
          key: "claude-code:pg-links",
          kind: "agent",
          name: "Delivery Chain Agent",
          metadata: {
            hostname: "macbook",
            machineId: "macbook-m4",
            herdrCoreId: "macbook",
            hcTerminal: "t99",
            hcAddress: "hc://macbook/t99",
          },
        },
      },
      T0,
    );

    const prUpsert = await repo.upsertLinks(
      {
        agentKey: "claude-code:pg-links",
        links: [
          {
            kind: "pr",
            ref: "shepherdjerred/monorepo#6001",
            role: "authored",
            title: "feat: central registry",
            status: "merged",
          },
          {
            kind: "tracker_issue",
            ref: "AI-601",
            role: "primary",
          },
        ],
      },
      T0,
    );
    const prLink = prUpsert.links.find((link) => link.kind === "pr");
    expect(prLink).toBeDefined();

    await repo.upsertLinks(
      {
        agentKey: "claude-code:pg-links",
        links: [
          {
            kind: "delivery",
            ref: "rel-6001",
            role: "release",
            status: "deployed",
            viaLinkId: prLink?.id,
          },
        ],
      },
      T0,
    );

    const byRef = await repo.findLinksByRef({
      kind: "pr",
      refId: "shepherdjerred/monorepo#6001",
      includeDerived: true,
    });
    expect(byRef.links).toHaveLength(1);
    expect(byRef.derivedLinks).toHaveLength(1);
    expect(byRef.derivedLinks[0]?.refId).toBe("rel-6001");
    expect(byRef.derivedLinks[0]?.viaLinkId).toBe(prLink?.id);

    await repo.reportWorktree(
      {
        machineId: "macbook-m4",
        hostname: "macbook",
        path: "/Users/jerred/.herdr/worktrees/monorepo/pg-links",
        branch: "feat/pg-links",
        agentKey: "claude-code:pg-links",
      },
      T0,
    );
    const resolvedWorktree = await repo.resolveTarget(
      "macbook:/Users/jerred/.herdr/worktrees/monorepo/pg-links",
    );
    expect(resolvedWorktree.primaryAgent?.key).toBe("claude-code:pg-links");

    const resolvedIssue = await repo.resolveTarget("AI-601");
    expect(resolvedIssue.primaryAgent?.key).toBe("claude-code:pg-links");

    const removed = await repo.markWorktreeRemoved(
      {
        machineId: "macbook-m4",
        path: "/Users/jerred/.herdr/worktrees/monorepo/pg-links",
      },
      new Date(T0.getTime() + 10_000),
    );
    expect(removed.removedCount).toBe(1);

    const sha = createHash("sha256").update("# Plan").digest("hex");
    const plan = await repo.upsertPlan(
      {
        agentKey: "claude-code:pg-links",
        title: "PG Plan",
        sourcePath: "/Users/jerred/.claude/plans/pg.md",
        s3Key: "plans/v1/macbook-m4/pg.md",
        sha256: sha,
        bytes: 6,
      },
      T0,
    );
    const fetchedPlan = await repo.findPlanById(plan.id);
    expect(fetchedPlan?.sha256).toBe(sha);

    const swept = await repo.sweepStale(300, new Date(T0.getTime() + 600_000));
    expect(swept.sweptCount).toBe(1);
    expect(swept.sweptKeys).toEqual(["claude-code:pg-links"]);
  });
});

describe("PostgreSQL AgentsRepository — folded Brim persistence", () => {
  it("persists Brim quotas, billing, history, and HerdrPriority in Postgres", async () => {
    await clean();
    const repo = createRepository();

    await repo.registerAgent(
      {
        agent: {
          key: "claude-code:pg-brim",
          kind: "agent",
          name: "Brim Terminal Agent",
          metadata: { herdrCoreId: "macbook", hcTerminal: "t5" },
        },
      },
      T0,
    );

    const collectedAt = cocoaSeconds(T0);
    await repo.publishMacBook(
      {
        version: 1,
        collectedAt,
        quotas: [
          {
            provider: "claude-code",
            status: "current",
            snapshot: {
              provider: "claude-code",
              sourceTimestamp: collectedAt,
              windows: [
                {
                  id: "5h",
                  label: "5h",
                  kind: { rolling: { durationSeconds: 18_000 } },
                  usedPercent: 33,
                  resetAt: collectedAt + 3600,
                  sourceTimestamp: collectedAt,
                },
              ],
            },
          },
        ],
        billing: [
          {
            platform: "anthropic",
            status: "current",
            snapshot: {
              platform: "anthropic",
              workspaceNames: ["Personal"],
              monthlySpend: 10,
              projectedSpend: 20,
              sourceTimestamp: collectedAt,
              creditGrants: [],
            },
          },
        ],
        quotaHistory: [
          {
            provider: "claude-code",
            windowID: "5h",
            label: "5h",
            kind: { rolling: { durationSeconds: 18_000 } },
            usedPercent: 33,
            recordedAt: collectedAt,
          },
        ],
      },
      T0,
    );

    const collector = await repo.getBrimCollector();
    const quotas = await repo.getBrimQuotas(T0);
    const billing = await repo.getBrimBilling(T0);
    const history = await repo.getBrimQuotaHistory(T0);
    expect(collector.collectedAt).toBe(collectedAt);
    expect(quotas[0]?.status).toBe("current");
    expect(billing[0]?.status).toBe("current");
    expect(history).toHaveLength(1);

    const put = await repo.putHerdrPriority(
      "macbook",
      "t5",
      { priority: "p1", title: "Priority test" },
      T0,
    );
    expect(put.applied).toBe(true);
    expect(put.state.revision).toBe(1);

    const row = await db().herdrPriority.findUniqueOrThrow({
      where: { coreId_terminalId: { coreId: "macbook", terminalId: "t5" } },
    });
    expect(row.agentId).not.toBeNull();

    const conflict = await repo.putHerdrPriority(
      "macbook",
      "t5",
      { priority: "p0", expectedRevision: 0 },
      T0,
    );
    expect(conflict.applied).toBe(false);

    const recoveredAt = new Date(T0.getTime() + 5000);
    const recovered = await repo.heartbeatBatch(
      {
        entries: [],
        vanishedTerminals: [
          {
            herdrCoreId: "macbook",
            hcTerminal: "t5",
            recoveredAgentKey: "claude-code:pg-brim",
          },
        ],
      },
      recoveredAt,
    );
    expect(recovered.endedKeys).toEqual(["claude-code:pg-brim"]);
    expect(await repo.getHerdrPriority("macbook", "t5")).toMatchObject({
      ended: false,
      priority: "p1",
    });
    await repo.registerAgent(
      {
        agent: {
          key: "claude-code:pg-brim",
          kind: "agent",
          name: "Late report",
        },
        status: "active",
      },
      T0,
    );
    expect(await repo.findAgentByKey("claude-code:pg-brim")).toMatchObject({
      status: "ended",
      exitReason: "terminal_recovered_to_shell",
    });
    await repo.registerAgent(
      {
        agent: {
          key: "claude-code:pg-brim",
          kind: "agent",
          name: "Resumed report",
        },
        status: "active",
      },
      new Date(T0.getTime() + 8000),
    );

    const batch = await repo.heartbeatBatch(
      {
        entries: [],
        vanishedTerminals: [{ herdrCoreId: "macbook", hcTerminal: "t5" }],
      },
      new Date(T0.getTime() + 10_000),
    );
    expect(batch.endedKeys).toEqual(["claude-code:pg-brim"]);
    const endedPriority = await repo.getHerdrPriority("macbook", "t5");
    expect(endedPriority.ended).toBe(true);
    await expect(repo.ping()).resolves.toBe(true);
  });
});
