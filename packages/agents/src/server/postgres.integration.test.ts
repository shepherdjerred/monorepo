import { createAgentsDatabase } from "#infrastructure/prisma-transaction.ts";
import { createHash } from "node:crypto";
import path from "node:path";
import {
  createEmptyTestDatabase,
  ensureSharedPostgres,
  envWithPostgresBin,
  runCommandAsync,
  type OwnedTestDatabaseHandle,
} from "@shepherdjerred/test-postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Prisma, type PrismaClient } from "#generated/prisma/client.ts";
import { createPrismaAssignmentsStore } from "#infrastructure/dispatch/prisma-assignments.ts";
import { createPrismaAgentsRepository } from "#infrastructure/prisma-repository.ts";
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
      agent_wakeups,
      agent_assignments,
      agent_snapshots,
      agent_plans,
      agent_links,
      agent_worktrees,
      herdr_priorities,
      worker_vitals,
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

it("retries rolled-back writes up to 4 times on P2034 and skips non-conflict errors", async () => {
  await clean();
  const agent = {
    key: "codex:write-conflict",
    kind: "agent" as const,
    name: "Write conflict",
  };
  const repo = createPrismaAgentsRepository(db());
  const conflict = new Prisma.PrismaClientKnownRequestError("write conflict", {
    code: "P2034",
    clientVersion: "test",
  });
  const transaction = vi.spyOn(db(), "$transaction");
  try {
    transaction.mockRejectedValueOnce(conflict);
    await expect(
      repo.heartbeatBatch({ entries: [{ agent }] }, T0),
    ).resolves.toMatchObject({ processed: 1, snapshotsRecorded: 1 });
    expect(transaction).toHaveBeenCalledTimes(2);
    transaction
      .mockClear()
      .mockRejectedValueOnce(conflict)
      .mockRejectedValueOnce(conflict)
      .mockRejectedValueOnce(conflict)
      .mockRejectedValueOnce(conflict);
    const links = {
      agentKey: agent.key,
      links: [{ kind: "pr" as const, ref: "123" }],
    };
    await expect(repo.upsertLinks(links, T0)).resolves.toMatchObject({
      agentKey: agent.key,
    });
    expect(transaction).toHaveBeenCalledTimes(5);
    transaction
      .mockClear()
      .mockRejectedValueOnce(conflict)
      .mockRejectedValueOnce(conflict)
      .mockRejectedValueOnce(conflict)
      .mockRejectedValueOnce(conflict)
      .mockRejectedValueOnce(conflict);
    await expect(repo.upsertLinks(links, T0)).rejects.toBe(conflict);
    expect(transaction).toHaveBeenCalledTimes(5);
    const expired = new Prisma.PrismaClientKnownRequestError(
      "transaction expired",
      { code: "P2028", clientVersion: "test" },
    );
    transaction.mockClear().mockRejectedValueOnce(expired);
    await expect(repo.upsertLinks(links, T0)).rejects.toBe(expired);
    expect(transaction).toHaveBeenCalledTimes(1);
  } finally {
    transaction.mockRestore();
  }
});

it("handles concurrent overlapping heartbeat batches and priority imports without deadlocks", async () => {
  await clean();
  const repoA = createRepository();
  const repoB = createRepository();
  const entriesAsc = Array.from({ length: 10 }, (_, index) => ({
    agent: {
      key: `codex:concurrent-${String(index).padStart(2, "0")}`,
      kind: "agent" as const,
      name: `Concurrent ${String(index)}`,
      metadata: {
        herdrCoreId: index % 2 === 0 ? "karpathy" : "macbook",
        hcTerminal: `t${String(index)}`,
      },
    },
    links: [
      { kind: "pr" as const, ref: `repo#${String(index)}`, role: "authored" },
      { kind: "tracker_issue" as const, ref: `AI-${String(index)}` },
    ],
  }));
  const entriesDesc = [...entriesAsc].reverse();
  const prioritiesAsc = entriesAsc.map((entry, index) => ({
    coreId: entry.agent.metadata.herdrCoreId,
    terminalId: entry.agent.metadata.hcTerminal,
    priority: index % 2 === 0 ? ("p0" as const) : ("p1" as const),
  }));
  const prioritiesDesc = [...prioritiesAsc].reverse();

  await Promise.all([
    repoA.heartbeatBatch({ entries: entriesAsc }, T0),
    repoB.heartbeatBatch(
      { entries: entriesDesc },
      new Date(T0.getTime() + 1000),
    ),
    repoA.importHerdrPriorities(
      { source: "macbook", priorities: prioritiesAsc },
      T0,
    ),
    repoB.importHerdrPriorities(
      { source: "other", priorities: prioritiesDesc },
      new Date(T0.getTime() + 1000),
    ),
  ]);

  const listed = await repoA.listAgents({ limit: 20 });
  expect(listed.total).toBe(10);
  const priorities = await repoA.listHerdrPriorities();
  expect(priorities).toHaveLength(10);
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

describe("PostgreSQL AgentsRepository — fleet search", () => {
  it("searches every advertised field and keeps the machine filter", async () => {
    await clean();
    const repo = createRepository();
    await repo.heartbeatBatch(
      {
        entries: [
          {
            agent: {
              key: "codex:search-1",
              kind: "agent",
              name: "Fleet One",
              metadata: {
                hostname: "macbook",
                machineId: "mac-m4",
                harness: "codex",
                branch: "fix/Fleet-Search",
                worktree: "/repo/pool-seven",
              },
            },
          },
          {
            agent: {
              key: "claude-code:search-2",
              kind: "agent",
              name: "Fleet Two",
              metadata: { hostname: "karpathy", harness: "claude-code" },
            },
          },
        ],
      },
      T0,
    );
    const keysFor = async (input: Parameters<typeof repo.listAgents>[0]) => {
      const { items } = await repo.listAgents(input);
      return items
        .map((item) => item.key)
        .toSorted((left, right) => left.localeCompare(right));
    };

    for (const query of ["fix/fleet-search", "POOL-SEVEN", "mac-m4"]) {
      expect(await keysFor({ query }), query).toEqual(["codex:search-1"]);
    }
    // One field has to hold all of it, as in the in-memory repository.
    expect(await keysFor({ query: "one macbook" })).toEqual([]);
    expect(await keysFor({ query: "fleet" })).toHaveLength(2);
    expect(await keysFor({ query: "fleet", machine: "karpathy" })).toEqual([
      "claude-code:search-2",
    ]);
  });
});

function agentJoinedBy(joint: string, key: string) {
  return {
    agent: {
      key,
      kind: "agent" as const,
      name: `name${joint}end`,
      metadata: {
        harness: "codex",
        branch: `branch${joint}end`,
        worktree: `C:${joint}Users${joint}J`,
      },
    },
  };
}

describe("PostgreSQL AgentsRepository — literal search text", () => {
  it.each(["%", "_", "\\"])("searches for %s as itself", async (character) => {
    await clean();
    const repo = createRepository();
    await repo.heartbeatBatch(
      {
        entries: [
          agentJoinedBy(character, "codex:special"),
          agentJoinedBy("-", "codex:plain"),
        ],
      },
      T0,
    );
    for (const query of [
      character,
      `name${character}end`,
      `branch${character}end`,
      `c:${character}users${character}j`,
    ]) {
      const { items } = await repo.listAgents({ query });
      expect(
        items.map((item) => item.key),
        query,
      ).toEqual(["codex:special"]);
    }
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

describe("PostgreSQL AgentsRepository — HerdrPriority persistence", () => {
  it("persists HerdrPriority and links vanished terminals in Postgres", async () => {
    await clean();
    const repo = createRepository();

    await repo.registerAgent(
      {
        agent: {
          key: "claude-code:pg-priority",
          kind: "agent",
          name: "Terminal Priority Agent",
          metadata: { herdrCoreId: "macbook", hcTerminal: "t5" },
        },
      },
      T0,
    );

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
            recoveredAgentKey: "claude-code:pg-priority",
          },
        ],
      },
      recoveredAt,
    );
    expect(recovered.endedKeys).toEqual(["claude-code:pg-priority"]);
    expect(await repo.getHerdrPriority("macbook", "t5")).toMatchObject({
      ended: false,
      priority: "p1",
    });
    await repo.registerAgent(
      {
        agent: {
          key: "claude-code:pg-priority",
          kind: "agent",
          name: "Late report",
        },
        status: "active",
      },
      T0,
    );
    expect(await repo.findAgentByKey("claude-code:pg-priority")).toMatchObject({
      status: "ended",
      exitReason: "terminal_recovered_to_shell",
    });
    await repo.registerAgent(
      {
        agent: {
          key: "claude-code:pg-priority",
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
    expect(batch.endedKeys).toEqual(["claude-code:pg-priority"]);
    const endedPriority = await repo.getHerdrPriority("macbook", "t5");
    expect(endedPriority.ended).toBe(true);
    await expect(repo.ping()).resolves.toBe(true);
  });

  it("back-links pre-existing HerdrPriority rows on register/heartbeat and returns list enrichments", async () => {
    await clean();
    const repo = createRepository();

    await repo.putHerdrPriority(
      "karpathy",
      "t16w",
      { priority: "p0", title: "Base36 Terminal" },
      T0,
    );
    const beforeRow = await db().herdrPriority.findUniqueOrThrow({
      where: { coreId_terminalId: { coreId: "karpathy", terminalId: "t16w" } },
    });
    expect(beforeRow.agentId).toBeNull();

    const first = await repo.registerAgent(
      {
        agent: {
          key: "claude-code:pg-backlink-1",
          kind: "agent",
          name: "Backlink Agent 1",
          metadata: {
            herdrCoreId: "karpathy",
            hcTerminal: "t16w",
            hcAddress: "hc://karpathy/t16w",
          },
        },
        links: [
          { kind: "trace", ref: "t-1" },
          { kind: "alert", ref: "a-1" },
          { kind: "delivery", ref: "d-1" },
          { kind: "artifact", ref: "art-1" },
          { kind: "plan", ref: "p-1" },
          { kind: "forum_post", ref: "FM-1" },
          { kind: "tracker_issue", ref: "AI-1" },
          { kind: "pr", ref: "shepherdjerred/monorepo#100" },
          { kind: "incident", ref: "INC-1" },
        ],
      },
      T0,
    );
    const afterRegister = await db().herdrPriority.findUniqueOrThrow({
      where: { coreId_terminalId: { coreId: "karpathy", terminalId: "t16w" } },
    });
    expect(afterRegister.agentId).toBe(first.agent.id);

    const listed = await repo.listAgents({ limit: 10 });
    expect(listed.prioritiesByKey?.["claude-code:pg-backlink-1"]).toBe("p0");
    expect(
      listed.topLinksByKey?.["claude-code:pg-backlink-1"]?.map((l) => l.kind),
    ).toEqual([
      "incident",
      "pr",
      "tracker_issue",
      "forum_post",
      "plan",
      "artifact",
    ]);

    const t1 = new Date(T0.getTime() + 5000);
    await repo.heartbeatBatch(
      {
        entries: [
          {
            agent: {
              key: "codex:pg-backlink-2",
              kind: "agent",
              name: "Backlink Agent 2",
              metadata: { herdrCoreId: "karpathy", hcTerminal: "t16w" },
            },
          },
        ],
      },
      t1,
    );
    const second = await repo.findAgentByKey("codex:pg-backlink-2");
    const afterHeartbeat = await db().herdrPriority.findUniqueOrThrow({
      where: { coreId_terminalId: { coreId: "karpathy", terminalId: "t16w" } },
    });
    expect(afterHeartbeat.agentId).toBe(second?.id);

    const prLinksByKind = await repo.listLinksByKind({
      kind: "pr",
      refIds: ["PR#100"],
      limit: 20,
    });
    expect(prLinksByKind.items.map((item) => item.refId)).toEqual([
      "shepherdjerred/monorepo#100",
    ]);
    const prLinksByShortRef = await repo.findLinksByRef({
      kind: "pr",
      refId: "PR#100",
      includeDerived: false,
    });
    expect(prLinksByShortRef.links.map((item) => item.refId)).toEqual([
      "shepherdjerred/monorepo#100",
    ]);
  });
});

describe("PostgreSQL AgentsRepository — AgentWakeup queue", () => {
  it("persists deduplicated wakeups, suppresses blocked/ended agents, claims atomically, and handles ack transitions", async () => {
    await clean();
    const repo = createRepository();

    await repo.registerAgent(
      {
        agent: {
          key: "codex:pg-wakeup-live",
          kind: "agent",
          name: "PG Live Wakeup",
          metadata: {
            hostname: "karpathy.local",
            machineId: "karpathy",
            herdrCoreId: "karpathy",
            hcTerminal: "t77",
            hcAddress: "karpathy/t77",
          },
        },
        status: "active",
      },
      T0,
    );
    await repo.registerAgent(
      {
        agent: {
          key: "claude-code:pg-wakeup-blocked",
          kind: "agent",
          name: "PG Blocked Wakeup",
          metadata: {
            hostname: "karpathy.local",
            machineId: "karpathy",
            hcTerminal: "t78",
          },
        },
        status: "blocked",
      },
      T0,
    );

    const headSha = "1".repeat(40);
    const baseSha = "2".repeat(40);

    // Concurrent enqueue calls race safely on the unique index.
    const raced = await Promise.all(
      Array.from({ length: 4 }, () =>
        repo.enqueueWakeup(
          {
            agentKey: "codex:pg-wakeup-live",
            prNumber: 6749,
            eventKind: "pr-merge-conflict",
            headSha,
            baseSha,
            message: "PR #6749 conflicts with main.",
            metadata: { conflictPaths: ["a.ts"] },
          },
          T0,
        ),
      ),
    );
    expect(raced.filter((r) => r.created)).toHaveLength(1);
    expect(new Set(raced.map((r) => r.wakeup?.id)).size).toBe(1);

    const blocked = await repo.enqueueWakeup(
      {
        agentKey: "claude-code:pg-wakeup-blocked",
        prNumber: 6749,
        eventKind: "pr-merge-conflict",
        headSha,
        baseSha,
        message: "Should be suppressed.",
      },
      T0,
    );
    expect(blocked.suppressed).toBe(true);
    expect(blocked.wakeup?.status).toBe("suppressed");

    const claimed = await repo.claimPendingWakeups(
      { hostname: "karpathy", machineId: "karpathy", limit: 10 },
      T0,
    );
    expect(claimed.items).toHaveLength(1);
    const id = claimed.items[0]?.id;
    expect(id).toBeDefined();
    if (id === undefined) throw new Error("expected claimed wakeup");

    // Second claim within lease yields zero items.
    const claimedAgain = await repo.claimPendingWakeups(
      { hostname: "karpathy" },
      new Date(T0.getTime() + 10_000),
    );
    expect(claimedAgain.items).toHaveLength(0);

    // Three failed acks transition to expired.
    const fail1 = await repo.ackWakeup(
      { id, outcome: "failed", reason: "err-1" },
      new Date(T0.getTime() + 15_000),
    );
    expect(fail1.wakeup.status).toBe("pending");
    const fail2 = await repo.ackWakeup(
      { id, outcome: "failed", reason: "err-2" },
      new Date(T0.getTime() + 20_000),
    );
    expect(fail2.wakeup.status).toBe("pending");
    const fail3 = await repo.ackWakeup(
      { id, outcome: "failed", reason: "err-3" },
      new Date(T0.getTime() + 25_000),
    );
    expect(fail3.wakeup.status).toBe("expired");
    expect(fail3.wakeup.attemptCount).toBe(3);

    // Distinct baseSha creates a new wakeup and delivers cleanly.
    const second = await repo.enqueueWakeup(
      {
        agentKey: "codex:pg-wakeup-live",
        prNumber: 6749,
        eventKind: "pr-merge-conflict",
        headSha,
        baseSha: "3".repeat(40),
        message: "PR #6749 conflicts with newer main.",
      },
      new Date(T0.getTime() + 30_000),
    );
    expect(second.created).toBe(true);
    const secondId = second.wakeup?.id;
    if (secondId === undefined) throw new Error("expected second wakeup");
    const acked = await repo.ackWakeup(
      { id: secondId, outcome: "delivered" },
      new Date(T0.getTime() + 35_000),
    );
    expect(acked.wakeup.status).toBe("delivered");
  });
});

describe("PostgreSQL AgentsRepository — initiator and WorkerVitals", () => {
  it("persists and promotes initiator, filters listAgents by initiator, and upserts worker_vitals preserving last_dispatched_at", async () => {
    await clean();
    const repo = createRepository();

    const human = await repo.registerAgent(
      {
        agent: {
          key: "claude-code:pg-human",
          kind: "agent",
          name: "PG Human",
        },
      },
      T0,
    );
    expect(human.agent.initiator).toBe("human");

    const machine = await repo.registerAgent(
      {
        agent: {
          key: "codex:pg-machine",
          kind: "agent",
          name: "PG Machine",
          metadata: { herdrInitiator: "machine" },
        },
      },
      T0,
    );
    expect(machine.agent.initiator).toBe("machine");

    const machineList = await repo.listAgents({
      initiator: "machine",
      limit: 10,
    });
    expect(machineList.items.map((item) => item.key)).toEqual([
      "codex:pg-machine",
    ]);

    const t1 = new Date(T0.getTime() + 5000);
    await repo.heartbeatBatch(
      {
        entries: [
          {
            agent: {
              key: "codex:pg-machine",
              kind: "agent",
              name: "PG Machine",
              metadata: { herdrInitiator: "human" },
            },
          },
        ],
        hostVitals: {
          machineId: "karpathy-linux",
          hostname: "karpathy",
          platform: "linux",
          cpuUtilPct: 30,
          cpuCores: 16,
          memoryUsedPct: 42,
          freeMemoryMb: 32_000,
          memoryPressure: "warn",
          onBattery: false,
          observedAt: t1.toISOString(),
        },
      },
      t1,
    );
    const promoted = await repo.findAgentByKey("codex:pg-machine");
    expect(promoted?.initiator).toBe("human");

    const initialVitals = await repo.listWorkerVitals();
    expect(initialVitals[0]?.memoryPressure).toBe("warn");

    const dispatchedAt = new Date(T0.getTime() + 6000);
    await db().workerVitals.update({
      where: { machineId: "karpathy-linux" },
      data: { lastDispatchedAt: dispatchedAt },
    });

    const t2 = new Date(T0.getTime() + 10_000);
    await repo.heartbeatBatch(
      {
        entries: [],
        hostVitals: {
          machineId: "karpathy-linux",
          cpuUtilPct: 75,
          cpuCores: 16,
          memoryUsedPct: 60,
          freeMemoryMb: 20_000,
          observedAt: t2.toISOString(),
        },
      },
      t2,
    );

    const vitals = await repo.listWorkerVitals();
    expect(vitals).toHaveLength(1);
    expect(vitals[0]).toMatchObject({
      machineId: "karpathy-linux",
      hostname: "karpathy",
      platform: "linux",
      cpuUtilPct: 75,
      freeMemoryMb: 20_000,
      memoryPressure: null,
      onBattery: false,
      observedAt: t2.toISOString(),
      lastDispatchedAt: dispatchedAt.toISOString(),
    });

    const t3 = new Date(T0.getTime() + 15_000);
    await repo.touchWorkerDispatchedAt("karpathy", t3);
    const touchedVitals = await repo.listWorkerVitals();
    expect(touchedVitals[0]?.lastDispatchedAt).toBe(t3.toISOString());
  });
});

describe("PostgreSQL PrismaAssignmentsStore — partial unique index and lifecycle", () => {
  it("enforces single active assignment per issue under concurrent enqueue and allows re-enqueue after terminal states", async () => {
    await clean();
    const store = createPrismaAssignmentsStore(db());

    const concurrent = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        store.enqueue(
          {
            issueIdentifier: "AI-777",
            issueTitle: `Attempt ${String(index)}`,
            issueDescription: "Concurrent enqueue test",
            issueEffort: "m",
            issueLabels: ["backend"],
            provider: "auto",
            resourceLocks: ["test-postgres"],
            note: "race check",
          },
          "herdr",
          T0,
        ),
      ),
    );
    expect(concurrent.filter((result) => result.created)).toHaveLength(1);
    expect(new Set(concurrent.map((result) => result.assignment.id)).size).toBe(
      1,
    );

    const firstId = concurrent[0]?.assignment.id;
    expect(firstId).toBeDefined();
    if (firstId === undefined) throw new Error("expected assignment id");

    const dup = await store.enqueue(
      { issueIdentifier: "AI-777", provider: "auto" },
      "herdr",
      new Date(T0.getTime() + 1000),
    );
    expect(dup.created).toBe(false);
    expect(dup.assignment.id).toBe(firstId);

    const cancelled = await store.cancel(
      firstId,
      "operator cancelled",
      new Date(T0.getTime() + 2000),
    );
    expect(cancelled?.status).toBe("cancelled");

    const second = await store.enqueue(
      { issueIdentifier: "AI-777", issueTitle: "Retry 1", provider: "codex" },
      "herdr",
      new Date(T0.getTime() + 3000),
    );
    expect(second.created).toBe(true);
    expect(second.assignment.id).not.toBe(firstId);

    await store.update(
      second.assignment.id,
      {
        status: "failed",
        lastError: "worker crashed",
        completedAt: new Date(T0.getTime() + 4000),
      },
      new Date(T0.getTime() + 4000),
    );

    const third = await store.enqueue(
      { issueIdentifier: "AI-777", issueTitle: "Retry 2", provider: "auto" },
      "herdr",
      new Date(T0.getTime() + 5000),
    );
    expect(third.created).toBe(true);

    await store.update(
      third.assignment.id,
      {
        status: "completed",
        prNumber: 9001,
        prUrl: "https://github.com/shepherdjerred/monorepo/pull/9001",
        completedAt: new Date(T0.getTime() + 6000),
      },
      new Date(T0.getTime() + 6000),
    );

    const fourth = await store.enqueue(
      { issueIdentifier: "AI-777", issueTitle: "Follow-up", provider: "auto" },
      "herdr",
      new Date(T0.getTime() + 7000),
    );
    expect(fourth.created).toBe(true);

    const byIssues = await store.getActiveByIssues(["AI-777", "AI-999"]);
    expect(byIssues["AI-777"]?.id).toBe(fourth.assignment.id);
    expect(byIssues["AI-999"]).toBeUndefined();

    const history = await store.listByIssue("AI-777");
    expect(history).toHaveLength(4);
    expect(history[0]?.id).toBe(fourth.assignment.id);
  });

  it("guards updates by expected status and restarts a pr_ready run once under concurrency", async () => {
    await clean();
    const store = createPrismaAssignmentsStore(db());
    const input = { issueIdentifier: "AI-778", provider: "auto" } as const;
    const first = await store.enqueue(input, "herdr", T0);

    expect(
      await store.update(
        first.assignment.id,
        { expectedStatus: "running", status: "pr_ready" },
        T0,
      ),
    ).toBeNull();
    const ready = await store.update(
      first.assignment.id,
      { expectedStatus: "queued", status: "pr_ready" },
      T0,
    );
    expect(ready?.status).toBe("pr_ready");

    const plain = await store.enqueue(input, "herdr", T0);
    expect(plain.created).toBe(false);

    const later = new Date(T0.getTime() + 1000);
    const restarts = await Promise.all(
      Array.from({ length: 4 }, () =>
        store.enqueue({ ...input, restartPrReady: true }, "herdr", later),
      ),
    );
    expect(restarts.filter((result) => result.created)).toHaveLength(1);
    const ids = new Set(restarts.map((result) => result.assignment.id));
    expect(ids.size).toBe(1);
    expect(ids.has(first.assignment.id)).toBe(false);
    expect(await store.getById(first.assignment.id)).toMatchObject({
      status: "completed",
    });
  });
});
