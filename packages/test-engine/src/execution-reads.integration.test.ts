import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { Prisma, type PrismaClient } from "#generated/prisma/client.ts";
import {
  provisionTestDatabase,
  type TestDatabaseHandle,
} from "./postgres-test-database.ts";
import { InMemoryTestEngineRepository } from "./store/repository-memory.ts";
import {
  queryFlakyCases,
  queryFlakyTests,
  querySlowestTests,
  SLOW_EXECUTION_MS,
} from "./reads/cases.ts";
import {
  queryExecutionCount,
  queryMatrixRunGroups,
  queryWorkspaceLatestClasses,
  queryWorkspaceStats,
  type ReadDb,
} from "./store/repository-prisma-queries.ts";
import { PrismaTestEngineRepository } from "./store/repository-prisma.ts";
import { createApp } from "./server.ts";
import type { TestEngineRepository } from "./store/repository.ts";
import type {
  FlakyTestRow,
  IngestRunPayload,
  WindowDays,
} from "./shared/ingest-schema.ts";

const fixedNow = new Date("2026-12-06T20:00:00.000Z");
const cutoff = new Date("2026-11-22T20:00:00.000Z");

/** A small deterministic generator, so a failure repeats exactly. */
function createRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 48_271) % 2_147_483_647;
    return state / 2_147_483_647;
  };
}

function withoutKey<T extends object, K extends keyof T>(
  row: T,
  key: K,
): Omit<T, K> {
  const { [key]: _, ...rest } = row;
  return rest;
}

function statusFor(roll: number): "failed" | "skipped" | "passed" {
  if (roll < 0.05) return "failed";
  return roll < 0.15 ? "skipped" : "passed";
}

/** Run `index` of the parity data: skips, flakes, failures and mixed runners. */
function randomRun(random: () => number, index: number): IngestRunPayload {
  const testCases: IngestRunPayload["testCases"] = [];
  for (let item = 0; item < 40; item += 1) {
    if (random() < 0.4) continue;
    testCases.push({
      workspace: `packages/ws-${String(item % 6)}`,
      suiteName: "random.test.ts",
      caseName: `case-${String(item)}`,
      runner: item % 7 === 0 ? "vitest-browser" : "vitest",
      status: statusFor(random()),
      // Every third case has executions above the slow threshold.
      durationMs: Math.round(random() * (item % 3 === 0 ? 9000 : 1100)),
      retries: item % 5 === 0 && random() < 0.5 ? 1 : 0,
    });
  }
  const testClass = (["unit", "e2e", "browser", "integration"] as const)[
    index % 4
  ];
  const trigger = (["main", "pr", "nightly"] as const)[index % 3];
  return {
    pipelineNumber: index + 1,
    workflow: "random",
    testClass,
    trigger,
    commitSha: `sha-${String(index)}`,
    branch: "main",
    event: "push",
    status: random() < 0.2 ? "failed" : "passed",
    durationMs: 1000 + index,
    startedAt: new Date(
      fixedNow.getTime() - index * 7 * 3_600_000,
    ).toISOString(),
    testCases,
  };
}

/** Equally flaky tests may come back in either order. */
function byName(rows: readonly FlakyTestRow[]) {
  return rows
    .map((row) => withoutKey(row, "testCaseId"))
    .sort((a, b) => a.caseName.localeCompare(b.caseName));
}

/** What every page shows, without the ids each repository makes up itself. */
async function readPages(repo: TestEngineRepository, windowDays: WindowDays) {
  const matrix = await repo.getReadinessMatrix(windowDays);
  const workspaces = await repo.getWorkspaceHealth(windowDays);
  const flakes = await repo.listFlakyTests({ windowDays, limit: 200 });
  // Limit 5 is answered from slow executions; 200 falls back to every case.
  const slowest = await repo.listSlowestTests({ windowDays, limit: 5 });
  const slowestOfAll = await repo.listSlowestTests({ windowDays, limit: 200 });
  const oneWorkspace = { windowDays, workspace: "packages/ws-0" };
  const oneRunner = { windowDays, runner: "vitest-browser" };
  const filteredFlakes = [
    ...(await repo.listFlakyTests(oneWorkspace)),
    ...(await repo.listFlakyTests(oneRunner)),
  ];
  const filteredSlowest = [
    ...(await repo.listSlowestTests({ ...oneWorkspace, limit: 2 })),
    ...(await repo.listSlowestTests({ ...oneRunner, limit: 2 })),
  ];
  return {
    stats: await repo.getOverviewExecutionStats(windowDays),
    matrix: matrix.map((row) =>
      Object.values(row.cells).map((cell) => withoutKey(cell, "latestRunId")),
    ),
    workspaces: workspaces.map((row) => ({
      ...row,
      classes: row.classes.map((entry) => withoutKey(entry, "runId")),
    })),
    flakes: byName(flakes),
    filteredFlakes: byName(filteredFlakes),
    slowest: [...slowest, ...slowestOfAll, ...filteredSlowest].map((row) =>
      withoutKey(row, "testCaseId"),
    ),
  };
}

describe("execution reads match the in-memory repository", () => {
  let handle: TestDatabaseHandle;

  beforeAll(async () => {
    handle = await provisionTestDatabase();
  });
  afterAll(async () => {
    await handle.teardown();
  });

  it("on random runs with skips, flakes, failures, mixed runners and slow cases", async () => {
    const postgres = new PrismaTestEngineRepository(
      handle.prisma,
      () => fixedNow,
    );
    const memory = new InMemoryTestEngineRepository(() => fixedNow);
    const random = createRandom(20_261_224);
    for (let index = 0; index < 60; index += 1) {
      const run = randomRun(random, index);
      await postgres.ingestRun(run);
      await memory.ingestRun(run);
    }

    for (const windowDays of [7, 14] as const) {
      const pages = await readPages(postgres, windowDays);
      expect(pages.flakes.length).toBeGreaterThan(3);
      expect(pages.slowest[0]?.p95DurationMs).toBeGreaterThan(
        SLOW_EXECUTION_MS,
      );
      expect(pages).toEqual(await readPages(memory, windowDays));
    }
  });
});

/** 200 unit runs of 1,500 cases and 40 e2e runs of 50. */
const EXECUTIONS = 302_000;

const PlanSchema = z.looseObject({
  "Node Type": z.string(),
  "Relation Name": z.string().optional(),
  "Actual Rows": z.number(),
  "Actual Loops": z.number(),
  get Plans() {
    return z.array(PlanSchema).default([]);
  },
});
type Plan = z.infer<typeof PlanSchema>;

const ExplainSchema = z.tuple([
  z.object({ "QUERY PLAN": z.tuple([z.object({ Plan: PlanSchema })]) }),
]);

function planNodes(plan: Plan): Plan[] {
  return [plan, ...plan.Plans.flatMap((child) => planNodes(child))];
}

async function explain(prisma: PrismaClient, query: Prisma.Sql) {
  const [{ "QUERY PLAN": plans }] = ExplainSchema.parse(
    await prisma.$queryRaw(
      Prisma.sql`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${query}`,
    ),
  );
  const nodes = planNodes(plans[0].Plan);
  return {
    // A sort, or an index walked in order to avoid one.
    rowsOrdered: Math.max(
      0,
      ...nodes
        .filter((node) => /Sort$|^Index Scan$/u.test(node["Node Type"]))
        .map((node) => node["Actual Rows"] * node["Actual Loops"]),
    ),
    scansAllExecutions: nodes.some(
      (node) =>
        node["Node Type"] === "Seq Scan" &&
        node["Relation Name"] === "test_executions",
    ),
  };
}

/** Explains every query a read runs, then runs it for its real answer. */
function explainingDb(prisma: PrismaClient) {
  const plans: Awaited<ReturnType<typeof explain>>[] = [];
  const db: ReadDb = {
    $queryRaw: async (query) => {
      plans.push(await explain(prisma, query));
      return prisma.$queryRaw(query);
    },
  };
  return { db, plans };
}

/** The API over `prisma`, and the reads that wait for a lock in PostgreSQL. */
function serveOver(prisma: PrismaClient) {
  const app = createApp({
    repository: new PrismaTestEngineRepository(prisma, () => fixedNow),
    ready: () => Promise.resolve(true),
    ingestToken: undefined,
  });
  return {
    statusOf: async (procedure: string, signal?: AbortSignal) => {
      const input = encodeURIComponent(JSON.stringify({ windowDays: 14 }));
      const response = await app.request(
        `/trpc/${procedure}?input=${input}`,
        signal ? { signal } : {},
      );
      return response.status;
    },
    blockedReads: async () =>
      z.array(z.object({ pid: z.number().int() })).parse(
        await prisma.$queryRaw`
          SELECT pid FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
            AND query LIKE '%test_executions%'
        `,
      ),
  };
}

/**
 * The pages slowed from about 2 s to 12 minutes as `test_executions` grew,
 * because two plans that were harmless on a small table got worse with it:
 * putting every execution in order, and scanning all of them to answer for a few
 * runs or cases. Both show up in the plan at this size, long before they are
 * slow, so this checks plans instead of timing them.
 */
describe("execution reads keep their query plans at volume", () => {
  let handle: TestDatabaseHandle;

  beforeAll(async () => {
    handle = await provisionTestDatabase();
    const { prisma } = handle;
    await prisma.$executeRaw`
      INSERT INTO test_cases (id, workspace, suite_name, case_name, runner)
      SELECT 'case-' || n, 'packages/ws-' || (n % 40), 'volume.test.ts',
        'case ' || n, CASE WHEN n > 2990 THEN 'vitest-browser' ELSE 'vitest' END
      FROM generate_series(1, 3000) n
    `;
    await prisma.$executeRaw`
      INSERT INTO test_runs (id, pipeline_number, workflow, test_class, trigger,
        commit_sha, branch, event, status, duration_ms, started_at)
      SELECT 'run-' || n, n, 'volume', CASE WHEN n > 200 THEN 'e2e' ELSE 'unit' END,
        'main', 'sha', 'main', 'push', 'passed', 1000,
        ${fixedNow}::timestamptz - n * interval '1 hour'
      FROM generate_series(1, 240) n
    `;
    await prisma.$executeRaw`
      INSERT INTO test_executions
        (id, run_id, test_case_id, status, duration_ms, retries, created_at)
      SELECT gen_random_uuid()::text, 'run-' || r, 'case-' || c,
        CASE WHEN c % 100 = 0 THEN 'flaky' ELSE 'passed' END,
        CASE WHEN c % 25 = 0 THEN 1500 + (c * 7 + r * 13) % 4000
          ELSE (c * 31 + r * 17) % 700 END,
        CASE WHEN c % 100 = 0 THEN 1 ELSE 0 END,
        ${fixedNow}::timestamptz - r * interval '1 hour'
      FROM generate_series(1, 240) r
      CROSS JOIN LATERAL generate_series(
        CASE WHEN r > 200 THEN 2951 ELSE 1 + (r % 2) * 1450 END,
        CASE WHEN r > 200 THEN 3000 ELSE 1500 + (r % 2) * 1450 END
      ) c
    `;
    await prisma.$executeRaw`VACUUM ANALYZE test_executions`;
    await prisma.$executeRaw`ANALYZE test_runs, test_cases`;
  });
  afterAll(async () => {
    await handle.teardown();
  });

  it("notices the original Overview count, which sorted every execution", async () => {
    const plan = await explain(
      handle.prisma,
      Prisma.sql`
        SELECT COUNT(DISTINCT te.test_case_id) FILTER (WHERE te.status = 'flaky')
        FROM test_executions te
        WHERE te.created_at >= ${cutoff}
      `,
    );
    expect(plan.rowsOrdered).toBeGreaterThan(EXECUTIONS * 0.9);
  });

  it("reads the matrix and flaky tests through indexes, not a table scan", async () => {
    const { db, plans } = explainingDb(handle.prisma);
    const runIds = Array.from(
      { length: 40 },
      (_, n) => `run-${String(n + 201)}`,
    );
    const groups = await queryMatrixRunGroups(db, runIds);
    expect(groups.size).toBe(40);
    const cases = await queryFlakyCases(handle.prisma, cutoff);
    expect(cases.testCaseIds).toHaveLength(30);
    expect(await queryFlakyTests(db, cases, { limit: 6 })).toHaveLength(6);

    expect(plans).toHaveLength(2);
    for (const plan of plans) {
      expect(plan.scansAllExecutions).toBe(false);
      expect(plan.rowsOrdered).toBeLessThan(EXECUTIONS * 0.25);
    }
  });

  it("answers every page without putting all executions in order", async () => {
    const { db, plans } = explainingDb(handle.prisma);
    expect(await queryExecutionCount(db, cutoff)).toBe(EXECUTIONS);
    await queryFlakyCases(db, cutoff);
    await queryWorkspaceStats(db, cutoff);
    await queryWorkspaceLatestClasses(db, cutoff);
    expect(await querySlowestTests(db, { cutoff, limit: 50 })).toHaveLength(50);

    // Five plans: the slowest list did not need its scan of every case.
    expect(plans).toHaveLength(5);
    for (const plan of plans) {
      expect(plan.rowsOrdered).toBeLessThan(EXECUTIONS * 0.25);
    }
  });

  it("runs one query for concurrent callers and stops it when they leave", async () => {
    const { prisma } = handle;
    const { blockedReads, statusOf: request } = serveOver(prisma);
    const statusOf = (signal?: AbortSignal) => request("tests.slowest", signal);
    const callers = [new AbortController(), new AbortController()];

    // Holding the table makes the read wait for as long as the test needs.
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`LOCK TABLE test_executions IN ACCESS EXCLUSIVE MODE`;
      const statuses = callers.map(({ signal }) => statusOf(signal));
      await expect.poll(blockedReads, { timeout: 10_000 }).toHaveLength(1);

      callers[0]?.abort();
      expect(await statuses[0]).toBe(499);
      expect(await blockedReads()).toHaveLength(1);

      callers[1]?.abort();
      expect(await statuses[1]).toBe(499);
      await expect.poll(blockedReads, { timeout: 10_000 }).toHaveLength(0);
    });

    // The connection that was cancelled is healthy again.
    expect(await statusOf()).toBe(200);
  });

  it("does not start a page's other scans once one of them has failed", async () => {
    const { prisma } = handle;
    const { blockedReads, statusOf } = serveOver(prisma);
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`LOCK TABLE test_executions IN ACCESS EXCLUSIVE MODE`;
      const status = statusOf("overview.workspaces");
      await expect.poll(blockedReads, { timeout: 10_000 }).toHaveLength(1);

      // Ends the running scan with the same error code as a statement timeout.
      const [running] = await blockedReads();
      await prisma.$queryRaw`SELECT pg_cancel_backend(${running?.pid}::int)`;
      expect(await status).toBe(500);

      // If the failed request left its other scans queued, they would hold the
      // single scan slot and stay blocked after a fresh request is aborted.
      const next = new AbortController();
      const nextStatus = statusOf("tests.slowest", next.signal);
      await expect.poll(blockedReads, { timeout: 10_000 }).toHaveLength(1);
      next.abort();
      expect(await nextStatus).toBe(499);
      await expect.poll(blockedReads, { timeout: 10_000 }).toHaveLength(0);
    });
    expect(await statusOf("overview.workspaces")).toBe(200);
  });
});
