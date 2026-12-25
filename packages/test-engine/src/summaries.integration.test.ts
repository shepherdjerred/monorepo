import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "#generated/prisma/client.ts";
import {
  provisionTestDatabase,
  type TestDatabaseHandle,
} from "./postgres-test-database.ts";
import { OVER_MS } from "./repository-prisma-summaries.ts";
import { PrismaTestEngineRepository } from "./repository-prisma.ts";
import { isFlakyExecution } from "./repository.ts";
import type { IngestRunPayload } from "./shared/ingest-schema.ts";

const NOW = new Date("2026-12-10T12:00:00.000Z");
const STATUSES = ["passed", "failed", "flaky", "skipped"] as const;

let handle: TestDatabaseHandle | undefined;

beforeAll(async () => {
  handle = await provisionTestDatabase();
});

afterAll(async () => {
  await handle?.teardown();
});

function database(): PrismaClient {
  if (handle === undefined) {
    throw new Error("Test database handle was not initialized");
  }
  return handle.prisma;
}

/** `seed` varies each test's status, retries and duration between uploads. */
function upload(input: {
  readonly pipelineNumber: number;
  readonly seed: number;
  readonly startedAt?: string;
  readonly tests?: number;
  readonly firstTest?: number;
}): IngestRunPayload {
  const { pipelineNumber, seed, tests = 60, firstTest = 0 } = input;
  return {
    pipelineNumber,
    workflow: "summaries",
    commitSha: "summarysha1",
    branch: "main",
    event: "push",
    status: "failed",
    durationMs: 1000,
    startedAt: input.startedAt ?? NOW.toISOString(),
    testCases: Array.from({ length: tests }, (_, index) => {
      const n = firstTest + index;
      return {
        workspace: `@shepherdjerred/ws-${String(n % 3)}`,
        suiteName: "summaries.test.ts",
        caseName: `case-${String(n)}`,
        runner: n % 5 === 0 ? ("vitest-browser" as const) : ("vitest" as const),
        status: STATUSES[(n + seed) % STATUSES.length] ?? "passed",
        durationMs: ((n + 1) * (seed + 7) * 131) % 40_000,
        retries: (n + seed) % 8 === 0 ? 1 : 0,
      };
    }),
  };
}

type Counts = {
  total: number;
  passed: number;
  failed: number;
  flaky: number;
  skipped: number;
};

function countResult(
  counts: Counts,
  result: { readonly status: string; readonly retries: number },
): void {
  counts.total += 1;
  if (isFlakyExecution(result.status, result.retries)) counts.flaky += 1;
  else if (result.status === "passed") counts.passed += 1;
  else if (result.status === "failed") counts.failed += 1;
  else counts.skipped += 1;
}

const noCounts = (): Counts => ({
  total: 0,
  passed: 0,
  failed: 0,
  flaky: 0,
  skipped: 0,
});

function expectedSummaries(
  results: readonly {
    readonly runId: string;
    readonly testCaseId: string;
    readonly status: string;
    readonly retries: number;
    readonly durationMs: number;
    readonly createdAt: Date;
    readonly testCase: { readonly workspace: string; readonly runner: string };
  }[],
) {
  const days = new Map<string, Counts & { sumMs: number; overMs: number[] }>();
  const runs = new Map<string, Counts & { buckets: Map<number, number> }>();
  for (const result of results) {
    const dayKey = `${result.testCaseId} ${result.createdAt.toISOString().slice(0, 10)}`;
    const day = days.get(dayKey) ?? {
      ...noCounts(),
      sumMs: 0,
      overMs: OVER_MS.map(() => 0),
    };
    days.set(dayKey, day);
    const runKey = `${result.runId} ${result.testCase.workspace} ${String(result.testCase.runner === "vitest-browser")}`;
    const run = runs.get(runKey) ?? {
      ...noCounts(),
      buckets: new Map<number, number>(),
    };
    runs.set(runKey, run);
    countResult(day, result);
    countResult(run, result);
    if (result.status === "skipped") continue;
    day.sumMs += result.durationMs;
    day.overMs = day.overMs.map(
      (count, index) =>
        count + (result.durationMs >= (OVER_MS[index] ?? 0) ? 1 : 0),
    );
    const bucket = Math.floor(Math.log(result.durationMs + 1) / Math.log(1.1));
    run.buckets.set(bucket, (run.buckets.get(bucket) ?? 0) + 1);
  }
  return {
    days: Object.fromEntries(days),
    runs: Object.fromEntries(
      [...runs].map(([key, { buckets, ...counts }]) => [
        key,
        { ...counts, buckets: [...buckets].sort(([a], [b]) => a - b) },
      ]),
    ),
  };
}

async function storedSummaries(prisma: PrismaClient) {
  const days = await prisma.testDayStat.findMany({
    where: { total: { not: 0 } },
  });
  const runs = await prisma.runWorkspaceStat.findMany();
  return {
    days: Object.fromEntries(
      days.map(({ testCaseId, day, sumMs, maxMs: _, ...rest }) => [
        `${testCaseId} ${day.toISOString().slice(0, 10)}`,
        { ...rest, sumMs: Number(sumMs) },
      ]),
    ),
    runs: Object.fromEntries(
      runs.map(
        ({ runId, workspace, isBrowser, buckets, bucketCounts, ...rest }) => [
          `${runId} ${workspace} ${String(isBrowser)}`,
          {
            ...rest,
            buckets: buckets.map((bucket, index) => [
              bucket,
              bucketCounts[index],
            ]),
          },
        ],
      ),
    ),
  };
}

/** Recounts every stored result here, so the SQL isn't checked with itself. */
async function expectSummariesToMatchResults(): Promise<void> {
  const prisma = database();
  const results = await prisma.testExecution.findMany({
    include: { testCase: { select: { workspace: true, runner: true } } },
  });
  expect(results.length).toBeGreaterThan(0);
  expect(await storedSummaries(prisma)).toEqual(expectedSummaries(results));
}

describe("execution summaries", () => {
  it("count new runs, also on both sides of midnight UTC", async () => {
    const repo = new PrismaTestEngineRepository(database(), () => NOW);
    for (const [index, startedAt] of [
      "2026-12-09T23:59:59.999Z",
      "2026-12-10T00:00:00.000Z",
      "2026-12-10T09:00:00.000Z",
    ].entries()) {
      await repo.ingestRun(
        upload({ pipelineNumber: 100 + index, seed: index, startedAt }),
      );
    }
    await expectSummariesToMatchResults();
  });

  it("follow a replacement with other tests, results and day", async () => {
    const repo = new PrismaTestEngineRepository(database(), () => NOW);
    await repo.ingestRun(upload({ pipelineNumber: 200, seed: 1 }));
    const replaced = await repo.ingestRun(
      upload({
        pipelineNumber: 200,
        seed: 6,
        tests: 40,
        firstTest: 30,
        startedAt: "2026-12-08T10:00:00.000Z",
      }),
    );
    expect(replaced.created).toBe(false);
    await expectSummariesToMatchResults();
  });

  it("count the longest duration a result can have", async () => {
    const run = upload({ pipelineNumber: 250, seed: 4 });
    await new PrismaTestEngineRepository(database(), () => NOW).ingestRun({
      ...run,
      testCases: run.testCases.map((testCase) => ({
        ...testCase,
        durationMs: 2_147_483_647,
      })),
    });
    await expectSummariesToMatchResults();
  });

  it("keep a day's maximum at or above every result", async () => {
    const [{ low }] = await database().$queryRaw<[{ low: number }]>`
      SELECT COUNT(*)::int AS low
      FROM test_executions te
      JOIN test_day_stats s ON s.test_case_id = te.test_case_id
        AND s.day = (te.created_at AT TIME ZONE 'UTC')::date
      WHERE te.status <> 'skipped' AND te.duration_ms > s.max_ms
    `;
    expect(low).toBe(0);
  });

  it("stay exact when overlapping runs are replaced at the same time", async () => {
    const repo = new PrismaTestEngineRepository(database(), () => NOW);
    const runs = [300, 301, 302, 303];
    for (let round = 0; round < 3; round += 1) {
      // Each run also arrives twice, as a retried upload does.
      await Promise.all(
        [...runs, ...runs].map((pipelineNumber, index) =>
          repo.ingestRun(
            upload({
              pipelineNumber,
              seed: round * 10 + index,
              tests: 300,
              firstTest: index * 20,
            }),
          ),
        ),
      );
    }
    await expectSummariesToMatchResults();
  });

  it("count a run that was stored before the summaries existed", async () => {
    const prisma = database();
    const repo = new PrismaTestEngineRepository(prisma, () => NOW);
    const { runId } = await repo.ingestRun(
      upload({ pipelineNumber: 400, seed: 2, firstTest: 1000 }),
    );
    // What the previous release leaves behind: results, and no summaries.
    const tests = await prisma.testExecution.findMany({ where: { runId } });
    await prisma.testDayStat.deleteMany({
      where: { testCaseId: { in: tests.map((test) => test.testCaseId) } },
    });
    await prisma.runWorkspaceStat.deleteMany({ where: { runId } });
    await prisma.testRun.update({
      where: { id: runId },
      data: { summarisedIngestAt: null },
    });

    await repo.ingestRun(
      upload({ pipelineNumber: 400, seed: 3, firstTest: 1000 }),
    );
    await expectSummariesToMatchResults();
  });

  it("remember the counted day when a release without summaries moves a run", async () => {
    const prisma = database();
    const repo = new PrismaTestEngineRepository(prisma, () => NOW);
    const { runId } = await repo.ingestRun(
      upload({ pipelineNumber: 500, seed: 2, firstTest: 2000 }),
    );
    const before = await storedSummaries(prisma);
    await prisma.testRun.update({
      where: { id: runId },
      data: {
        ingestedAt: new Date(NOW.getTime() + 1000),
        startedAt: new Date("2026-12-07T10:00:00.000Z"),
      },
    });

    const later = new Date(NOW.getTime() + 2000);
    await new PrismaTestEngineRepository(prisma, () => later).ingestRun(
      upload({
        pipelineNumber: 500,
        seed: 3,
        firstTest: 2000,
        startedAt: "2026-12-07T10:00:00.000Z",
      }),
    );
    const run = await prisma.testRun.findUniqueOrThrow({
      where: { id: runId },
    });
    expect(await storedSummaries(prisma)).toEqual(before);
    expect(run.summarisedIngestAt).toEqual(NOW);
    expect(run.summarisedDay).toEqual(new Date("2026-12-10"));
    expect(run.ingestedAt).toEqual(later);
  });
});
