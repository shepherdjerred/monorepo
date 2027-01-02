import path from "node:path";
import {
  createEmptyTestDatabase,
  ensureSharedPostgres,
  envWithPostgresBin,
  runCommandAsync,
  type OwnedTestDatabaseHandle,
} from "@shepherdjerred/test-postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ActorInput } from "#shared/contract.ts";
import type { PrismaClient } from "#generated/prisma/client.ts";
import {
  createPrismaSecurityRepository,
  createSecurityDatabase,
} from "#infrastructure/prisma-repository.ts";
import type { SecurityRepository } from "#infrastructure/repository.ts";
import { createSecurityEventBus } from "#server/event-bus.ts";
import { createSecurityService } from "#server/service.ts";

const packageRoot = path.resolve(import.meta.dir, "../..");

const AGENT: ActorInput = {
  key: "claude-code:pg-test",
  kind: "agent",
  name: "PG Security Auditor",
  metadata: { harness: "claude-code" },
};

let dbHandle: OwnedTestDatabaseHandle | undefined;
let prisma: PrismaClient | undefined;
const repositories: SecurityRepository[] = [];

function db(): PrismaClient {
  if (prisma === undefined) throw new Error("database not ready");
  return prisma;
}

function createRepo(): SecurityRepository {
  if (dbHandle === undefined) throw new Error("database not ready");
  const created = createPrismaSecurityRepository(
    createSecurityDatabase(dbHandle.url),
  );
  repositories.push(created);
  return created;
}

async function clean(): Promise<void> {
  await db().$executeRaw`TRUNCATE projects, actors RESTART IDENTITY CASCADE`;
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
    env: envWithPostgresBin({ SECURITY_DATABASE_URL: dbHandle.url }),
  });
  if (migrate.exitCode !== 0) {
    throw new Error(
      `security prisma migrate deploy failed: ${migrate.stderr || migrate.stdout}`,
    );
  }
  prisma = createSecurityDatabase(dbHandle.url);
});

afterAll(async () => {
  await Promise.all(repositories.map((created) => created.close()));
  await prisma?.$disconnect();
  await dbHandle?.drop();
});

describe("PostgreSQL security repository", () => {
  it("round-trips projects, submodules, points, connections, findings, scans, learnings, and cascades", async () => {
    await clean();
    const repo = createRepo();
    const service = createSecurityService({
      repository: repo,
      bus: createSecurityEventBus(),
      clock: () => new Date("2026-12-07T15:00:00.000Z"),
      newId: () => crypto.randomUUID(),
    });

    await expect(service.ready()).resolves.toBe(true);

    const project = await service.upsertProject({
      actor: AGENT,
      slug: "monorepo",
      name: "shepherdjerred/monorepo",
      repoUrl: "https://github.com/shepherdjerred/monorepo",
    });
    expect(project.slug).toBe("monorepo");

    // Batch upsert auto-creates submodule and persists points
    const points = await service.upsertPoints({
      actor: AGENT,
      projectSlug: "monorepo",
      points: [
        {
          submoduleSlug: "scout-api",
          submoduleName: "Scout API",
          lane: "entry_point",
          title: "Webhook route",
          filePath: "packages/scout/src/routes.ts",
          symbol: "postWebhook",
          lineStart: 15,
          lineEnd: 45,
          status: "verified",
          verifiedCommit: "abcdef1234",
          metadata: { method: "POST" },
        },
        {
          submoduleSlug: "scout-api",
          lane: "sink",
          title: "Database insert",
          filePath: "packages/scout/src/repo.ts",
          symbol: "saveEvent",
          status: "unverified",
        },
      ],
    });
    expect(points).toHaveLength(2);
    const p0 = points[0];
    const p1 = points[1];
    if (p0 === undefined || p1 === undefined) throw new Error("missing points");

    // Idempotent re-upsert keeps the same ID
    const [reupserted] = await service.upsertPoints({
      actor: AGENT,
      projectSlug: "monorepo",
      points: [
        {
          submoduleSlug: "scout-api",
          lane: "entry_point",
          title: "Webhook route v2",
          filePath: "packages/scout/src/routes.ts",
          symbol: "postWebhook",
        },
      ],
    });
    expect(reupserted?.id).toBe(p0.id);
    expect(reupserted?.title).toBe("Webhook route v2");

    // Connect points
    const conn = await service.connectPoints({
      actor: AGENT,
      projectSlug: "monorepo",
      fromPointId: p0.id,
      toPointId: p1.id,
      relation: "flows_to",
      note: "Parsed body writes to DB",
    });
    expect(conn.fromPointId).toBe(p0.id);

    // Log scan
    const scan = await service.logScan({
      actor: AGENT,
      projectSlug: "monorepo",
      kind: "full-audit",
      title: "Initial scan",
      commit: "abcdef1234",
      scope: "packages/scout",
      summary: "Found 2 issues",
      stats: { checked: 2 },
    });

    // Findings with sequence numbers and fingerprint idempotency
    const finding1 = await service.upsertFinding({
      actor: AGENT,
      projectSlug: "monorepo",
      submoduleSlug: "scout-api",
      scanId: scan.id,
      fingerprint: "scout:fp-1",
      title: "Missing signature verification",
      severity: "critical",
      category: "auth",
      cwe: "CWE-347",
      reproduction: "Send unsigned POST",
      reproductionStatus: "ready",
      pointIds: [p0.id],
    });
    const finding1Updated = await service.upsertFinding({
      actor: AGENT,
      projectSlug: "monorepo",
      submoduleSlug: "scout-api",
      fingerprint: "scout:fp-1",
      title: "Missing Ed25519 signature verification",
      severity: "critical",
      category: "auth",
      pointIds: [p0.id, p1.id],
    });
    const finding2 = await service.upsertFinding({
      actor: AGENT,
      projectSlug: "monorepo",
      submoduleSlug: "scout-api",
      title: "Unbounded query limit",
      severity: "medium",
      category: "dos",
    });
    expect(finding1Updated.id).toBe(finding1.id);
    expect([finding1.identifier, finding2.identifier]).toEqual([
      "SEC-1",
      "SEC-2",
    ]);
    expect(finding1Updated.pointCount).toBe(2);

    // Learning
    const learning = await service.upsertLearning({
      actor: AGENT,
      projectSlug: "monorepo",
      submoduleSlug: "scout-api",
      title: "Verify raw bytes before JSON parse",
      body: "Always verify Ed25519 over raw payload.",
      tags: ["crypto", "webhooks"],
    });
    expect(learning.tags).toEqual(["crypto", "webhooks"]);

    await db().finding.createMany({
      data: Array.from({ length: 10_001 }, (_, i) => ({
        projectId: project.id,
        fingerprint: "trivy:img:sample:" + String(i),
        title: "Raw observation",
        severity: "critical",
        category: "container-vulnerability",
        status: "open",
      })),
    });
    const curated = await service.listFindings({
      projectSlug: "monorepo",
      limit: 500,
    });
    expect(curated).toHaveLength(2);
    const decision = {
      ref: finding2.identifier,
      action: "prioritize" as const,
      rationale: "Plan work",
      expectedUpdatedAt: finding2.updatedAt,
    };
    const saved = await service.decideFinding(decision, {
      kind: "human",
      name: "Test",
      key: "human:test",
    });
    expect(saved.decisions?.[0]?.action).toBe("prioritize");
    await expect(service.decideFinding(decision, AGENT)).rejects.toThrow(
      "Finding changed",
    );

    // Attack surface map
    const map = await service.attackSurfaceMap("monorepo");
    expect(map.kpis.totalPoints).toBe(2);
    expect(map.kpis.openFindings).toBe(2);
    expect(map.kpis.highCriticalFindings).toBe(1);
    expect(map.kpis.mediumFindings).toBe(1);

    // Deleting submodule cascades its points & connections, and sets submoduleId = null on findings & learnings
    await service.deleteSubmodule({
      actor: AGENT,
      projectSlug: "monorepo",
      slug: "scout-api",
    });
    expect(await db().securityPoint.count()).toBe(0);
    expect(await db().pointConnection.count()).toBe(0);
    const detachedFinding = await service.getFinding("SEC-1");
    expect(detachedFinding.submoduleId).toBeNull();
    expect(detachedFinding.pointIds).toEqual([]);
    const detachedLearnings = await service.listLearnings({
      projectSlug: "monorepo",
      limit: 50,
    });
    expect(detachedLearnings[0]?.submoduleId).toBeNull();

    // Deleting project cascades everything
    await service.deleteProject({ actor: AGENT, slug: "monorepo" });
    expect(await db().project.count()).toBe(0);
    expect(await db().finding.count()).toBe(0);
    expect(await db().scan.count()).toBe(0);
    expect(await db().learning.count()).toBe(0);
  });
});
