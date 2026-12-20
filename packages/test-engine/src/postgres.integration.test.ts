import path from "node:path";
import {
  currentDatabaseOwner,
  databaseUrlFromAdmin,
  ensureSharedPostgres,
  envWithPostgresBin,
  ownerCommentSql,
  psqlMaintenanceCommandsAsync,
  runCommandAsync,
} from "@shepherdjerred/test-postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import type { PrismaClient } from "#generated/prisma/client.ts";
import { createPrismaClient } from "./db.ts";
import {
  buildMultiClassSampleRuns,
  buildSampleEvalRuns,
  createRichSeededRepository,
} from "./fixtures-rich.ts";
import { buildSampleRuns } from "./fixtures.ts";
import {
  MAX_RUN_DETAIL_EXECUTIONS,
  PrismaTestEngineRepository,
} from "./repository-prisma.ts";
import { createApp } from "./server.ts";

const IngestResponseSchema = z.object({
  runId: z.string(),
  created: z.boolean(),
});

const DetailEnvelopeSchema = z.object({
  result: z.object({
    data: z.object({
      run: z.object({ pipelineNumber: z.number() }),
      executions: z.array(z.unknown()),
      coverage: z.object({ workspaces: z.array(z.unknown()) }).nullable(),
    }),
  }),
});

type TestDatabaseHandle = {
  readonly prisma: PrismaClient;
  readonly teardown: () => Promise<void>;
};

async function provisionTestDatabase(): Promise<TestDatabaseHandle> {
  const { superUrl } = ensureSharedPostgres();
  const dbName = `test_engine_int_${crypto.randomUUID().replaceAll("-", "")}`;
  const targetUrl = databaseUrlFromAdmin(superUrl, dbName);
  const owner = currentDatabaseOwner();

  await psqlMaintenanceCommandsAsync(
    [`CREATE DATABASE "${dbName}"`, ownerCommentSql(dbName, owner)],
    { adminUrl: superUrl },
  );

  const migration = await runCommandAsync(["bun", "run", "migrate:deploy"], {
    cwd: path.resolve(import.meta.dir, ".."),
    env: envWithPostgresBin({ DATABASE_URL: targetUrl }),
  });
  if (migration.exitCode !== 0) {
    throw new Error(
      `Prisma migrate deploy failed: ${migration.stderr || migration.stdout}`,
    );
  }

  const client = createPrismaClient(targetUrl);
  return {
    prisma: client,
    teardown: async () => {
      await client.$disconnect();
      await psqlMaintenanceCommandsAsync(
        [`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`],
        { adminUrl: superUrl },
      );
    },
  };
}

let handle: TestDatabaseHandle | undefined;

beforeAll(async () => {
  handle = await provisionTestDatabase();
});

afterAll(async () => {
  await handle?.teardown();
});

async function assertParityWithInMemory(
  repo: PrismaTestEngineRepository,
  fixedNow: Date,
): Promise<void> {
  const { repository: memRepo } = await createRichSeededRepository(fixedNow);
  const pgOverview = await repo.getOverviewSummary(14);
  const memOverview = await memRepo.getOverviewSummary(14);
  expect({
    ...pgOverview,
    coverageByScope: pgOverview.coverageByScope.map(
      ({ latestRunId: _, ...rest }) => rest,
    ),
  }).toEqual({
    ...memOverview,
    coverageByScope: memOverview.coverageByScope.map(
      ({ latestRunId: _, ...rest }) => rest,
    ),
  });

  const pgMatrix = await repo.getReadinessMatrix(14);
  const memMatrix = await memRepo.getReadinessMatrix(14);
  const stripMatrixIds = (rows: typeof pgMatrix) =>
    rows.map((row) => ({
      testClass: row.testClass,
      cells: Object.fromEntries(
        Object.entries(row.cells).map(([k, cell]) => {
          const { latestRunId: _, ...rest } = cell;
          return [k, rest];
        }),
      ),
    }));
  expect(stripMatrixIds(pgMatrix)).toEqual(stripMatrixIds(memMatrix));

  const pgWorkspaces = await repo.getWorkspaceHealth(14);
  const memWorkspaces = await memRepo.getWorkspaceHealth(14);
  const stripWsIds = (rows: typeof pgWorkspaces) =>
    rows.map((row) => ({
      ...row,
      classes: row.classes.map(({ runId: _, ...rest }) => rest),
    }));
  expect(stripWsIds(pgWorkspaces)).toEqual(stripWsIds(memWorkspaces));

  const pgFlakes = await repo.listFlakyTests({ windowDays: 14 });
  const memFlakes = await memRepo.listFlakyTests({ windowDays: 14 });
  expect(pgFlakes).toMatchObject(
    memFlakes.map((row) => ({
      workspace: row.workspace,
      suiteName: row.suiteName,
      caseName: row.caseName,
      totalExecutions: row.totalExecutions,
      flakyExecutions: row.flakyExecutions,
      failedExecutions: row.failedExecutions,
      flakeRate: row.flakeRate,
      avgDurationMs: row.avgDurationMs,
      latestFailureKind: row.latestFailureKind,
      latestFailureMessage: row.latestFailureMessage,
    })),
  );

  const pgSlowest = await repo.listSlowestTests({ windowDays: 14 });
  const memSlowest = await memRepo.listSlowestTests({ windowDays: 14 });
  expect(pgSlowest).toMatchObject(
    memSlowest.map((row) => ({
      workspace: row.workspace,
      suiteName: row.suiteName,
      caseName: row.caseName,
      executions: row.executions,
      p50DurationMs: row.p50DurationMs,
      p95DurationMs: row.p95DurationMs,
      maxDurationMs: row.maxDurationMs,
      avgDurationMs: row.avgDurationMs,
    })),
  );

  const pgBrowserRuns = await repo.listRuns({ testClass: "browser" });
  const memBrowserRuns = await memRepo.listRuns({ testClass: "browser" });
  expect(pgBrowserRuns.map((r) => r.pipelineNumber)).toEqual(
    memBrowserRuns.map((r) => r.pipelineNumber),
  );

  const pgSuites7d = await repo.listEvalSuites(7);
  const memSuites7d = await memRepo.listEvalSuites(7);
  expect(
    pgSuites7d.map((s) => ({
      suite: s.suite,
      runCount: s.runCount,
      stale: s.stale,
    })),
  ).toEqual(
    memSuites7d.map((s) => ({
      suite: s.suite,
      runCount: s.runCount,
      stale: s.stale,
    })),
  );
}

describe("test-engine PostgreSQL integration", () => {
  it("ingests runs idempotently and answers overview, flakes, slowest, coverage, and run detail queries", async () => {
    if (handle === undefined) {
      throw new Error("Test database handle was not initialized");
    }

    const fixedNow = new Date("2026-12-06T20:00:00.000Z");
    const repo = new PrismaTestEngineRepository(handle.prisma, () => fixedNow);
    const app = createApp({
      repository: repo,
      ready: () => Promise.resolve(true),
      ingestToken: "pg-integration-token",
    });

    const samples = buildSampleRuns(fixedNow);
    const runIds: string[] = [];

    for (const sample of samples) {
      const res = await app.request("/api/ingest/run", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer pg-integration-token",
        },
        body: JSON.stringify(sample),
      });
      expect(res.status).toBe(200);
      const body = IngestResponseSchema.parse(await res.json());
      expect(body.created).toBe(true);
      runIds.push(body.runId);
    }

    // Re-ingest first run to prove idempotent upsert on (pipelineNumber, workflow)
    const reingest = await app.request("/api/ingest/run", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer pg-integration-token",
      },
      body: JSON.stringify(samples[0]),
    });
    expect(reingest.status).toBe(200);
    const reingestBody = IngestResponseSchema.parse(await reingest.json());
    expect(reingestBody.created).toBe(false);
    expect(reingestBody.runId).toBe(runIds[0]);

    const overview = await repo.getOverviewSummary(14);
    expect(overview.totalRuns).toBe(3);
    expect(overview.passedRuns).toBe(2);
    expect(overview.failedRuns).toBe(1);
    expect(overview.flakyTestCount).toBe(1);
    expect(overview.latestLineCoveragePct).toBe(83.9);

    const flakes = await repo.listFlakyTests({ windowDays: 14 });
    expect(flakes).toHaveLength(1);
    expect(flakes[0]?.workspace).toBe("@shepherdjerred/golink");
    expect(flakes[0]?.flakyExecutions).toBe(2);

    const slowest = await repo.listSlowestTests({ windowDays: 14 });
    expect(slowest[0]?.workspace).toBe("@shepherdjerred/delivery");
    expect(slowest[0]?.p95DurationMs).toBe(9100);

    const trends = await repo.getCoverageTrends(14);
    expect(trends).toHaveLength(3);
    expect(trends.map((t) => t.pipelineNumber)).toEqual([410, 411, 412]);

    const byWorkspace = await repo.getCoverageByWorkspace(14);
    expect(byWorkspace).toHaveLength(3);

    const detailRes = await app.request(
      `/trpc/runs.detail?input=${encodeURIComponent(JSON.stringify({ id: runIds[2] }))}`,
    );
    expect(detailRes.status).toBe(200);
    const detailJson = DetailEnvelopeSchema.parse(await detailRes.json());
    expect(detailJson.result.data.run.pipelineNumber).toBe(412);
    expect(detailJson.result.data.executions).toHaveLength(4);
    expect(detailJson.result.data.coverage?.workspaces).toHaveLength(3);

    // Multi-class runs, scoped coverage, readiness matrix, workspace health, and evals
    const extraRuns = buildMultiClassSampleRuns(fixedNow).slice(3);
    for (const run of extraRuns) {
      const res = await app.request("/api/ingest/run", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer pg-integration-token",
        },
        body: JSON.stringify(run),
      });
      expect(res.status).toBe(200);
    }

    const evalIds: string[] = [];
    for (const evalSample of buildSampleEvalRuns(fixedNow)) {
      const res = await app.request("/api/ingest/eval", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer pg-integration-token",
        },
        body: JSON.stringify(evalSample),
      });
      expect(res.status).toBe(200);
      const parsed = z
        .object({ evalRunId: z.string() })
        .parse(await res.json());
      evalIds.push(parsed.evalRunId);
    }

    const browserTrends = await repo.getCoverageTrends(14, "browser");
    expect(browserTrends).toHaveLength(1);
    expect(browserTrends[0]?.scope).toBe("browser");

    const extendedTrends = await repo.getCoverageTrends(14, "extended");
    expect(extendedTrends).toHaveLength(1);
    expect(extendedTrends[0]?.scope).toBe("extended");

    const comparison = await repo.getCoverageComparison(14);
    const trackerComp = comparison.find(
      (row) => row.workspace === "@shepherdjerred/tracker",
    );
    expect(trackerComp?.unitLinePct).toBe(84);
    expect(trackerComp?.extendedLinePct).toBe(68);

    const matrix = await repo.getReadinessMatrix(14);
    const browserCell = matrix.find((r) => r.testClass === "browser")?.cells
      .main;
    expect(browserCell?.status).toBe("passed");

    const workspaces = await repo.getWorkspaceHealth(14);
    const alertWs = workspaces.find(
      (ws) => ws.workspace === "@shepherdjerred/alert-dashboard",
    );
    expect(alertWs?.classes.map((c) => c.testClass)).toEqual([
      "browser",
      "e2e",
      "smoke",
    ]);

    const evalSuites = await repo.listEvalSuites(14);
    expect(evalSuites).toHaveLength(2);
    const evalDetail = await repo.getEvalRunDetail(evalIds[0] ?? "");
    expect(evalDetail?.metrics).toHaveLength(2);
    expect(evalDetail?.cases).toHaveLength(2);

    await assertParityWithInMemory(repo, fixedNow);
  });
});

describe("test-engine bulk chunked ingest", () => {
  it("ingests large multi-chunk runs and bounds run detail executions while preserving exact counts", async () => {
    if (handle === undefined) {
      throw new Error("Test database handle was not initialized");
    }

    const fixedNow = new Date("2026-12-06T21:00:00.000Z");
    const repo = new PrismaTestEngineRepository(handle.prisma, () => fixedNow);
    const totalCases = 2500;
    const testCases = Array.from({ length: totalCases }, (_, index) => ({
      workspace: index % 2 === 0 ? "@shepherdjerred/a" : "@shepherdjerred/b",
      suiteName: "bulk.test.ts",
      caseName: `case-${String(index)}`,
      runner: "vitest" as const,
      status:
        index < 2
          ? ("failed" as const)
          : index === 2
            ? ("flaky" as const)
            : ("passed" as const),
      durationMs: (index % 50) + 1,
      retries: index === 2 ? 1 : 0,
      ...(index < 2 ? { failureMessage: `boom-${String(index)}` } : {}),
    }));

    const result = await repo.ingestRun({
      pipelineNumber: 9999,
      workflow: "verify",
      commitSha: "bulksha1234",
      branch: "main",
      event: "push",
      status: "failed",
      durationMs: 42_000,
      startedAt: fixedNow.toISOString(),
      testCases,
    });
    expect(result.created).toBe(true);
    expect(result.testCasesIngested).toBe(totalCases);

    const listed = await repo.listRuns({ workflow: "verify", limit: 1 });
    expect(listed[0]?.pipelineNumber).toBe(9999);
    expect(listed[0]?.totalCases).toBe(totalCases);
    expect(listed[0]?.failedCases).toBe(2);
    expect(listed[0]?.flakyCases).toBe(1);
    expect(listed[0]?.passedCases).toBe(totalCases - 3);

    const detail = await repo.getRunDetail(result.runId);
    expect(detail?.run.totalCases).toBe(totalCases);
    expect(detail?.run.failedCases).toBe(2);
    expect(detail?.executions).toHaveLength(MAX_RUN_DETAIL_EXECUTIONS);
    expect(detail?.executions.slice(0, 3).map((e) => e.status)).toEqual([
      "failed",
      "failed",
      "flaky",
    ]);
  });

  it("ranks slowest tests identically under heavy-tail spikes where p95 < avg", async () => {
    if (handle === undefined) {
      throw new Error("Test database handle was not initialized");
    }

    const fixedNow = new Date("2026-12-06T22:00:00.000Z");
    const repo = new PrismaTestEngineRepository(handle.prisma, () => fixedNow);

    // Case A ("outlier-spike"): 19 fast runs (10ms) + 1 huge spike (10_000ms) -> avg=509.5ms, p95=10ms.
    // Case B ("bimodal-tail"): 18 fast runs (5ms) + 2 slow runs (400ms) -> avg=44.5ms, p95=400ms.
    // With limit=1, the seed by avg picks Case A (true p95=10ms), yet the exact Markov
    // prefilter must still retain Case B (max=400 >= 10, 20*avg=890 >= 10) and rank B #1.
    for (let i = 0; i < 20; i += 1) {
      await repo.ingestRun({
        pipelineNumber: 9100 + i,
        workflow: "verify",
        commitSha: `tailsha${String(i)}`,
        branch: "main",
        event: "push",
        status: "passed",
        durationMs: 1000,
        startedAt: fixedNow.toISOString(),
        testCases: [
          {
            workspace: "@shepherdjerred/tail-test",
            suiteName: "tail.test.ts",
            caseName: "outlier-spike",
            runner: "vitest",
            status: "passed",
            durationMs: i === 19 ? 10_000 : 10,
            retries: 0,
          },
          {
            workspace: "@shepherdjerred/tail-test",
            suiteName: "tail.test.ts",
            caseName: "bimodal-tail",
            runner: "vitest",
            status: "passed",
            durationMs: i >= 18 ? 400 : 5,
            retries: 0,
          },
        ],
      });
    }

    const topOne = await repo.listSlowestTests({
      windowDays: 14,
      workspace: "@shepherdjerred/tail-test",
      limit: 1,
    });
    expect(topOne).toHaveLength(1);
    expect(topOne[0]?.caseName).toBe("bimodal-tail");
    expect(topOne[0]?.p95DurationMs).toBe(400);
  });

  it("serializes concurrent writes to the same run and rolls back a rejected replacement", async () => {
    if (handle === undefined) {
      throw new Error("Test database handle was not initialized");
    }
    const { prisma } = handle;
    const now = new Date("2026-12-06T22:30:00.000Z");
    const repo = new PrismaTestEngineRepository(prisma, () => now);
    const [sample] = buildSampleRuns(now);
    const sampleCase = sample?.testCases[0];
    const coverage = sample?.coverage?.[0];
    if (
      sample === undefined ||
      sampleCase === undefined ||
      coverage === undefined
    ) {
      throw new Error("Expected a sample run with a case and coverage");
    }
    const run = { ...sample, pipelineNumber: 9970 };
    const attempts = await Promise.all(
      [10, 20].map((value) =>
        repo.ingestRun({
          ...run,
          durationMs: value,
          testCases: [{ ...sampleCase, durationMs: value }],
          coverage: [{ ...coverage, linesCovered: value }],
        }),
      ),
    );
    expect(attempts.filter((attempt) => attempt.created)).toHaveLength(1);
    const runId = attempts[0]?.runId;
    if (runId === undefined) throw new Error("No ingested run");
    expect(attempts.map((attempt) => attempt.runId)).toEqual([runId, runId]);
    const readRun = () =>
      prisma.testRun.findUniqueOrThrow({
        where: { id: runId },
        select: {
          durationMs: true,
          executions: { select: { durationMs: true, testCaseId: true } },
          coverageRun: { select: { coveredLines: true } },
        },
      });
    const stored = await readRun();
    expect(stored.executions).toHaveLength(1);
    expect(stored.executions[0]?.durationMs).toBe(stored.durationMs);
    expect(stored.coverageRun?.coveredLines).toBe(stored.durationMs);

    // Duplicate coverage rows fail after the run and its executions have been
    // replaced inside the transaction. The prior complete run must survive.
    await expect(
      repo.ingestRun({
        ...run,
        durationMs: 30,
        testCases: [],
        coverage: [coverage, coverage],
      }),
    ).rejects.toMatchObject({ code: "P2002" });
    expect(await readRun()).toEqual(stored);
  });
});
