import path from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import {
  createEmptyTestDatabase,
  ensureSharedPostgres,
  envWithPostgresBin,
  runCommandAsync,
  type OwnedTestDatabaseHandle,
} from "@shepherdjerred/test-postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { normalizeSentryEventPayload } from "#domain/envelope-normalize.ts";
import { PrismaClient } from "#generated/prisma/client.ts";
import { createPrismaErrorsRepository } from "#infrastructure/db.ts";
import type { ErrorsRepository } from "#infrastructure/repository-types.ts";
import { CANONICAL_PROJECTS } from "#infrastructure/seed-projects.ts";
import { createAdminServer } from "#server/admin-app.ts";
import {
  expectExistingIssuesKeepTheirEvents,
  expectOneIssueFromConcurrentFirstEvents,
} from "#test-support/grouping-cases.ts";
import { z } from "zod";
import {
  IssueListResponseSchema,
  OverviewResponseSchema,
  type ProjectSummary,
} from "#shared/contract.ts";

const packageRoot = path.resolve(import.meta.dir, "../..");

let dbHandle: OwnedTestDatabaseHandle | undefined;
let databaseUrl = "";
let prisma: PrismaClient | undefined;

beforeAll(async () => {
  const shared = ensureSharedPostgres();
  dbHandle = await createEmptyTestDatabase({
    prefix: "tracker",
    kind: "test",
    adminUrl: shared.superUrl,
  });
  databaseUrl = dbHandle.url;

  const migrate = await runCommandAsync(["bun", "run", "migrate:deploy"], {
    cwd: packageRoot,
    env: envWithPostgresBin({ DATABASE_URL: databaseUrl }),
  });
  if (migrate.exitCode !== 0) {
    throw new Error(
      `errors prisma migrate deploy failed: ${migrate.stderr || migrate.stdout}`,
    );
  }

  prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: databaseUrl }),
  });
});

afterAll(async () => {
  if (prisma !== undefined) {
    await prisma.$disconnect();
  }
  if (dbHandle !== undefined) {
    await dbHandle.drop();
  }
});

async function verifySeedRetentionAndOutbox(repo: ErrorsRepository): Promise<{
  readonly customProject: ProjectSummary;
  readonly issueId: string;
}> {
  const firstSeed = await repo.seedCanonicalProjects();
  expect(firstSeed).toBe(CANONICAL_PROJECTS.length);

  const secondSeed = await repo.seedCanonicalProjects();
  expect(secondSeed).toBe(0);

  const seeded = await repo.getProject("tracker");
  expect(seeded?.retentionMaxEvents).toBe(200);

  const customProject = await repo.createProject({
    name: "Custom Sandbox Service",
    alertOnNewIssue: true,
    alertOnRegression: true,
    retentionMaxEvents: 3,
  });
  expect(customProject.id).toBeGreaterThanOrEqual(100);

  let issueId = "";
  for (let idx = 1; idx <= 5; idx += 1) {
    const outcome = await repo.ingestEvent({
      projectId: customProject.id,
      publicKey: customProject.publicKey,
      normalizedEvent: normalizeSentryEventPayload({
        event_id: `pg_evt_${String(idx)}`,
        timestamp: new Date(1_732_500_000_000 + idx * 1000).toISOString(),
        release: "2026.11.25",
        exception: {
          values: [
            {
              type: "ReferenceError",
              value: "foo is not defined",
              stacktrace: {
                frames: [
                  {
                    filename: "src/worker.ts",
                    function: "runJob",
                    lineno: 10 + idx,
                    in_app: true,
                  },
                ],
              },
            },
          ],
        },
      }),
    });
    expect(outcome.status).toBe("accepted");
    if (outcome.status === "accepted") {
      issueId = outcome.issueId;
    }
  }

  const dup = await repo.ingestEvent({
    projectId: customProject.id,
    publicKey: customProject.publicKey,
    normalizedEvent: normalizeSentryEventPayload({
      event_id: "pg_evt_5",
      exception: {
        values: [{ type: "ReferenceError", value: "foo is not defined" }],
      },
    }),
  });
  expect(dup.status).toBe("duplicate");

  const updatedProject = await repo.getProject(customProject.id);
  expect(updatedProject?.digestedEventCount).toBe(5);
  expect(updatedProject?.storedEventCount).toBe(3);

  const issueDetail = await repo.getIssue(issueId);
  expect(issueDetail?.digestedEventCount).toBe(5);
  expect(issueDetail?.storedEventCount).toBe(3);

  const storedEvents = await repo.listEvents(issueId);
  expect(storedEvents?.items.map((e) => e.eventId)).toEqual([
    "pg_evt_5",
    "pg_evt_4",
    "pg_evt_3",
  ]);

  // Prisma rows carry the project slug that the event's links need.
  const newest = await repo.getEvent("pg_evt_5");
  expect(newest?.exceptions[0]?.type).toBe("ReferenceError");
  expect(issueDetail?.latestEvent).toEqual(newest);
  expect(await repo.getEvent(newest?.id ?? "")).toEqual(newest);

  const t0 = new Date();
  const firstClaim = await repo.claimPendingOutbox(10, t0);
  expect(firstClaim).toHaveLength(1);
  expect(firstClaim[0]?.kind).toBe("NEW_ISSUE");

  const concurrentClaim = await repo.claimPendingOutbox(10, t0);
  expect(concurrentClaim).toHaveLength(0);

  const claimedId = firstClaim[0]?.id ?? "";
  await repo.completeOutbox(claimedId, t0);

  return { customProject, issueId };
}

async function verifyNextReleaseRegression(
  repo: ErrorsRepository,
  customProject: ProjectSummary,
  issueId: string,
): Promise<void> {
  await repo.updateIssueState(issueId, {
    state: "RESOLVED_NEXT_RELEASE",
  });

  await repo.ingestEvent({
    projectId: customProject.id,
    publicKey: customProject.publicKey,
    normalizedEvent: normalizeSentryEventPayload({
      event_id: "pg_evt_same_rel",
      timestamp: new Date(1_732_502_000_000).toISOString(),
      release: "2026.11.25",
      exception: {
        values: [
          {
            type: "ReferenceError",
            value: "foo is not defined",
            stacktrace: {
              frames: [
                {
                  filename: "src/worker.ts",
                  function: "runJob",
                  lineno: 99,
                  in_app: true,
                },
              ],
            },
          },
        ],
      },
    }),
  });
  const sameReleaseIssue = await repo.getIssue(issueId);
  expect(sameReleaseIssue?.state).toBe("RESOLVED_NEXT_RELEASE");

  await repo.ingestEvent({
    projectId: customProject.id,
    publicKey: customProject.publicKey,
    normalizedEvent: normalizeSentryEventPayload({
      event_id: "pg_evt_new_rel",
      timestamp: new Date(1_732_505_000_000).toISOString(),
      release: "2026.11.26",
      exception: {
        values: [
          {
            type: "ReferenceError",
            value: "foo is not defined",
            stacktrace: {
              frames: [
                {
                  filename: "src/worker.ts",
                  function: "runJob",
                  lineno: 99,
                  in_app: true,
                },
              ],
            },
          },
        ],
      },
    }),
  });
  const regressedIssue = await repo.getIssue(issueId);
  expect(regressedIssue?.state).toBe("OPEN");
  expect(regressedIssue?.regressedCount).toBe(1);
}

describe("errors PostgreSQL 18 integration", () => {
  it("seeds canonical projects idempotently, allocates new project IDs >= 100, prunes overflow events, and locks outbox", async () => {
    if (prisma === undefined) {
      throw new Error("Prisma client was not initialized");
    }
    const repo = createPrismaErrorsRepository(prisma);
    const { customProject, issueId } = await verifySeedRetentionAndOutbox(repo);
    await verifyNextReleaseRegression(repo, customProject, issueId);

    const { app } = createAdminServer({
      repo,
      trackerClient: null,
      trackerCreationEnabled: () => Promise.resolve(true),
    });
    const overviewRes = await app.request(
      "http://errors.local/api/v1/overview",
    );
    expect(overviewRes.status).toBe(200);
    const overview = OverviewResponseSchema.parse(await overviewRes.json());
    expect(overview.totalUnresolved).toBe(1);

    // The tRPC procedures validate their output against the same contract,
    // so real Prisma rows must satisfy it too.
    const trpcRes = await app.request(
      "http://errors.local/trpc/overview.get,issues.list?batch=1&input=%7B%221%22%3A%7B%22tab%22%3A%22all%22%7D%7D",
    );
    expect(trpcRes.status).toBe(200);
    const [trpcOverview, trpcIssues] = z
      .tuple([
        z.object({ result: z.object({ data: OverviewResponseSchema }) }),
        z.object({ result: z.object({ data: IssueListResponseSchema }) }),
      ])
      .parse(await trpcRes.json());
    expect(trpcOverview.result.data).toEqual(overview);
    expect(trpcIssues.result.data.items.length).toBeGreaterThanOrEqual(1);
  });

  it("quarantines conflicting project IDs after each repository restart without affecting other projects", async () => {
    if (prisma === undefined)
      throw new Error("Prisma client was not initialized");
    const original = {
      id: 9101,
      slug: "occupied-test",
      name: "Occupied",
      publicKey: "collision-test-key",
    };
    const desired = { ...original, slug: "desired-test" };
    const safe = {
      id: 9102,
      slug: "safe-test",
      name: "Safe",
      publicKey: "safe-test-key",
    };
    const first = createPrismaErrorsRepository(prisma);
    await first.seedCanonicalProjects([original]);
    for (let restart = 0; restart < 2; restart += 1) {
      const conflicts: number[] = [];
      const repo = createPrismaErrorsRepository(prisma, {
        onCanonicalProjectConflicts: (entries) =>
          conflicts.push(...entries.map((entry) => entry.id)),
      });
      await repo.seedCanonicalProjects([desired, safe]);
      expect(conflicts).toEqual([9101]);
      expect(await repo.getProjectAuth(9101)).toBeNull();
      expect(await repo.getProjectAuth(9102)).toMatchObject({
        slug: "safe-test",
      });
      const event = normalizeSentryEventPayload({
        event_id: `safe-${String(restart)}`,
        message: "safe",
      });
      expect(
        await repo.ingestEvent({
          projectId: 9101,
          publicKey: original.publicKey,
          normalizedEvent: event,
        }),
      ).toEqual({ status: "unauthorized" });
      const accepted = await repo.ingestEvent({
        projectId: 9102,
        publicKey: safe.publicKey,
        normalizedEvent: event,
      });
      expect(accepted.status).toBe("accepted");
    }
  });

  it("handles concurrent first-seen release ingestion without unique-constraint failure", async () => {
    if (prisma === undefined)
      throw new Error("Prisma client was not initialized");
    const repo = createPrismaErrorsRepository(prisma);
    const project = {
      id: 9103,
      slug: "concurrent-release-test",
      name: "Concurrent Release",
      publicKey: "concurrent-release-key",
    };
    await repo.seedCanonicalProjects([project]);
    const release = "2026.12.21-race-test";
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        repo.ingestEvent({
          projectId: project.id,
          publicKey: project.publicKey,
          normalizedEvent: normalizeSentryEventPayload({
            event_id: `0000000000000000000000000000000${String(index)}`,
            message: `concurrent release event ${String(index)}`,
            release,
          }),
        }),
      ),
    );
    expect(results.every((result) => result.status === "accepted")).toBe(true);
    const releases = await repo.listReleases(project.id);
    expect(
      releases.items.filter((entry) => entry.version === release),
    ).toHaveLength(1);
  });

  it("keeps existing issues whole when grouping changes, and makes one issue from concurrent first events", async () => {
    if (prisma === undefined)
      throw new Error("Prisma client was not initialized");
    const repo = createPrismaErrorsRepository(prisma);
    const project = {
      id: 9104,
      slug: "grouping-test",
      name: "Grouping",
      publicKey: "grouping-test-key",
    };
    await repo.seedCanonicalProjects([project]);
    await expectExistingIssuesKeepTheirEvents(repo, project);
    await expectOneIssueFromConcurrentFirstEvents(repo, project);
  });
});
