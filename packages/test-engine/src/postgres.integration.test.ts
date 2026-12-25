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
import {
  ExecutionStatusSchema,
  type IngestRunPayload,
} from "./shared/ingest-schema.ts";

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

const PARITY_WORKSPACE = "@parity/ws";
const PARITY_TEXTS = [
  undefined,
  "",
  " ",
  "NULL",
  "null",
  "{}",
  '{"a",NULL}',
  String.raw`back\slash \n \"quoted\"`,
  `it's "quoted", with commas`,
  "line one\nline two\r\n\ttabbed",
  "$1 :name %s ?; DROP TABLE test_runs; --",
  "\u{1F600} e\u{301} \u{4E2D}\u{6587} \u{202E}\u{200B}",
  "x".repeat(8000),
];

function parityCases(offset: number): IngestRunPayload["testCases"] {
  const statuses = ExecutionStatusSchema.options;
  return PARITY_TEXTS.map((text, index) => ({
    workspace: PARITY_WORKSPACE,
    suiteName: `suite ${text?.slice(0, 40) ?? "none"}`,
    caseName: `case ${String(index)} ${text?.slice(0, 40) ?? "none"}`,
    runner: "vitest",
    status: statuses[(index + offset) % statuses.length] ?? "passed",
    durationMs: index === 0 ? 0 : 2_147_483_647 - index - offset,
    retries: (index + offset) % 3,
    failureKind: PARITY_TEXTS[(index + offset) % PARITY_TEXTS.length],
    failureMessage: text,
  }));
}

/** Stores the same results through Prisma's typed insert, one bind per value. */
async function insertTyped(
  prisma: PrismaClient,
  payload: IngestRunPayload,
): Promise<string> {
  const startedAt = new Date(payload.startedAt);
  const { id: runId } = await prisma.testRun.create({
    data: {
      pipelineNumber: payload.pipelineNumber,
      workflow: `${payload.workflow}-typed`,
      commitSha: payload.commitSha,
      branch: payload.branch,
      event: payload.event,
      status: payload.status,
      durationMs: payload.durationMs,
      startedAt,
    },
  });
  const cases = await prisma.testCase.findMany({
    where: { workspace: PARITY_WORKSPACE },
  });
  const idByName = new Map(cases.map((row) => [row.caseName, row.id]));
  await prisma.testExecution.createMany({
    data: payload.testCases.map((tc) => ({
      runId,
      testCaseId: idByName.get(tc.caseName) ?? "missing",
      status: tc.status,
      durationMs: tc.durationMs,
      retries: tc.retries,
      failureKind: tc.failureKind ?? null,
      failureMessage: tc.failureMessage ?? null,
      createdAt: startedAt,
    })),
  });
  return runId;
}

async function storedExecutions(prisma: PrismaClient, runId: string) {
  const rows = await prisma.testExecution.findMany({
    where: { runId },
    orderBy: { testCaseId: "asc" },
  });
  return rows.map(({ id: _id, runId: _runId, ...row }) => row);
}

describe("array uploads", () => {
  it("store the same rows as a typed insert, also when replacing a run", async () => {
    if (handle === undefined) {
      throw new Error("Test database handle was not initialized");
    }
    const { prisma } = handle;
    const [sample] = buildSampleRuns(new Date("2026-12-06T20:00:00.123Z"));
    if (sample === undefined) throw new Error("No sample run");

    for (const offset of [0, 1]) {
      const payload = {
        ...sample,
        workflow: "parity",
        testCases: parityCases(offset),
      };
      const { runId, created } = await new PrismaTestEngineRepository(
        prisma,
      ).ingestRun(payload);
      expect(created).toBe(offset === 0);

      const stored = await storedExecutions(prisma, runId);
      const typedRunId = await insertTyped(prisma, payload);
      expect(stored).toHaveLength(PARITY_TEXTS.length);
      expect(stored).toEqual(await storedExecutions(prisma, typedRunId));
      await prisma.testRun.delete({ where: { id: typedRunId } });
    }
    await prisma.testRun.deleteMany({ where: { workflow: "parity" } });
    await prisma.testCase.deleteMany({
      where: { workspace: PARITY_WORKSPACE },
    });
  });
});

describe("test-engine PostgreSQL integration", () => {
  it("applies the test_executions(created_at) index migration", async () => {
    if (handle === undefined) {
      throw new Error("Test database handle was not initialized");
    }
    const rawRows: unknown = await handle.prisma.$queryRaw`
      SELECT indexname
      FROM pg_indexes
      WHERE schemaname = 'public'
        AND tablename = 'test_executions'
        AND indexname = 'test_executions_created_at_idx'
    `;
    const rows = z.array(z.object({ indexname: z.string() })).parse(rawRows);
    expect(rows).toHaveLength(1);
  });

  it("stores executions under time-ordered ids", async () => {
    if (handle === undefined) {
      throw new Error("Test database handle was not initialized");
    }
    const [sample] = buildSampleRuns(new Date("2026-12-06T20:00:00.000Z"));
    if (sample === undefined) throw new Error("No sample run");
    const { runId } = await new PrismaTestEngineRepository(
      handle.prisma,
    ).ingestRun({
      ...sample,
      pipelineNumber: 990_001,
      workflow: "ordered-ids",
    });

    // Random ids would rewrite primary key pages all over the index.
    const stored = await handle.prisma.testExecution.findMany({
      where: { runId },
      select: { id: true },
    });
    expect(stored).toHaveLength(sample.testCases.length);
    for (const { id } of stored) {
      expect(id).toMatch(/^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-/u);
    }
    await handle.prisma.testRun.delete({ where: { id: runId } });
  });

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

const CaseTupleStateSchema = z.object({
  id: z.string(),
  caseName: z.string(),
  firstSeenAt: z.coerce.date(),
  lastSeenAt: z.coerce.date(),
  xmin: z.string(),
  ctid: z.string(),
});

type CaseTupleState = z.infer<typeof CaseTupleStateSchema>;

async function readCaseTupleStates(
  prisma: PrismaClient,
  workspace: string,
): Promise<Map<string, CaseTupleState>> {
  const rawRows: unknown = await prisma.$queryRaw`
    SELECT
      id,
      case_name AS "caseName",
      first_seen_at AS "firstSeenAt",
      last_seen_at AS "lastSeenAt",
      xmin::text AS "xmin",
      ctid::text AS "ctid"
    FROM test_cases
    WHERE workspace = ${workspace}
    ORDER BY case_name ASC
  `;
  const rows = z.array(CaseTupleStateSchema).parse(rawRows);
  return new Map(rows.map((row) => [row.caseName, row]));
}

function requireCaseState(
  states: ReadonlyMap<string, CaseTupleState>,
  caseName: string,
): CaseTupleState {
  const row = states.get(caseName);
  if (row === undefined) {
    throw new Error(`Expected test_cases row for ${caseName}`);
  }
  return row;
}

function buildCaseInput(workspace: string, caseName: string) {
  return {
    workspace,
    suiteName: "durability.test.ts",
    caseName,
    runner: "vitest" as const,
    status: "passed" as const,
    durationMs: 25,
    retries: 0,
  };
}

describe("test-engine test_cases last_seen_at write avoidance", () => {
  it("skips updates within 1 hour, advances at >= 1 hour, and never moves last_seen_at backward", async () => {
    if (handle === undefined) {
      throw new Error("Test database handle was not initialized");
    }
    const { prisma } = handle;
    const workspace = "@shepherdjerred/write-avoidance";
    const t0 = new Date("2026-12-06T12:00:00.123Z");
    const repo = new PrismaTestEngineRepository(prisma, () => t0);

    const ingestAt = (
      pipelineNumber: number,
      startedAt: Date,
      caseNames: readonly string[],
    ) =>
      repo.ingestRun({
        pipelineNumber,
        workflow: "verify",
        commitSha: `sha-${String(pipelineNumber)}`,
        branch: "main",
        event: "push",
        status: "passed",
        durationMs: 500,
        startedAt: startedAt.toISOString(),
        testCases: caseNames.map((name) => buildCaseInput(workspace, name)),
      });

    // 1. Initial ingest inserts test_cases with first_seen_at = last_seen_at = startedAt.
    const run1 = await ingestAt(8001, t0, ["case-a", "case-b"]);
    const afterRun1 = await readCaseTupleStates(prisma, workspace);
    const a1 = requireCaseState(afterRun1, "case-a");
    const b1 = requireCaseState(afterRun1, "case-b");
    expect(a1.firstSeenAt.toISOString()).toBe(t0.toISOString());
    expect(a1.lastSeenAt.toISOString()).toBe(t0.toISOString());
    expect(b1.firstSeenAt.toISOString()).toBe(t0.toISOString());
    expect(b1.lastSeenAt.toISOString()).toBe(t0.toISOString());

    // 2. Subsequent ingest 30m later resolves IDs, inserts executions, inserts new case-c,
    //    and performs ZERO PostgreSQL row updates (xmin and ctid unchanged) on case-a / case-b.
    const t1 = new Date(t0.getTime() + 30 * 60 * 1000);
    const run2 = await ingestAt(8002, t1, ["case-a", "case-b", "case-c"]);
    const afterRun2 = await readCaseTupleStates(prisma, workspace);
    const a2 = requireCaseState(afterRun2, "case-a");
    const b2 = requireCaseState(afterRun2, "case-b");
    const c2 = requireCaseState(afterRun2, "case-c");
    expect(a2).toEqual(a1);
    expect(b2).toEqual(b1);
    expect(c2.firstSeenAt.toISOString()).toBe(t1.toISOString());
    expect(c2.lastSeenAt.toISOString()).toBe(t1.toISOString());

    const run2Executions = await prisma.testExecution.findMany({
      where: { runId: run2.runId },
      select: { testCaseId: true, createdAt: true },
    });
    expect(run2Executions).toHaveLength(3);
    expect(new Set(run2Executions.map((row) => row.testCaseId))).toEqual(
      new Set([a1.id, b1.id, c2.id]),
    );
    expect(
      run2Executions.every(
        (row) => row.createdAt.toISOString() === t1.toISOString(),
      ),
    ).toBe(true);

    // 3. Ingest 1ms shy of 1 hour still avoids any update on case-a and case-b.
    const tJustUnder = new Date(t0.getTime() + 60 * 60 * 1000 - 1);
    await ingestAt(8003, tJustUnder, ["case-a", "case-b"]);
    const afterJustUnder = await readCaseTupleStates(prisma, workspace);
    expect(requireCaseState(afterJustUnder, "case-a")).toEqual(a1);
    expect(requireCaseState(afterJustUnder, "case-b")).toEqual(b1);

    // 4. Ingest exactly 1 hour after t0 advances case-a and case-b, while case-c (30m old) stays untouched.
    const tExactHour = new Date(t0.getTime() + 60 * 60 * 1000);
    await ingestAt(8004, tExactHour, ["case-a", "case-b", "case-c"]);
    const afterHour = await readCaseTupleStates(prisma, workspace);
    const a4 = requireCaseState(afterHour, "case-a");
    const b4 = requireCaseState(afterHour, "case-b");
    const c4 = requireCaseState(afterHour, "case-c");
    expect(a4.firstSeenAt.toISOString()).toBe(t0.toISOString());
    expect(a4.lastSeenAt.toISOString()).toBe(tExactHour.toISOString());
    expect(a4.xmin).not.toBe(a1.xmin);
    expect(b4.firstSeenAt.toISOString()).toBe(t0.toISOString());
    expect(b4.lastSeenAt.toISOString()).toBe(tExactHour.toISOString());
    expect(b4.xmin).not.toBe(b1.xmin);
    expect(c4).toEqual(c2);

    // 5. Older historical runs never move last_seen_at backward and do not rewrite test_cases tuples.
    const tHistoricalOld = new Date(t0.getTime() - 2 * 60 * 60 * 1000);
    const tHistoricalMid = new Date(t0.getTime() + 15 * 60 * 1000);
    const oldRun = await ingestAt(8005, tHistoricalOld, [
      "case-a",
      "case-b",
      "case-c",
    ]);
    await ingestAt(8006, tHistoricalMid, ["case-a", "case-b", "case-c"]);
    const afterHistorical = await readCaseTupleStates(prisma, workspace);
    expect(requireCaseState(afterHistorical, "case-a")).toEqual(a4);
    expect(requireCaseState(afterHistorical, "case-b")).toEqual(b4);
    expect(requireCaseState(afterHistorical, "case-c")).toEqual(c2);

    const oldRunExecs = await prisma.testExecution.findMany({
      where: { runId: oldRun.runId },
      select: { createdAt: true },
    });
    expect(oldRunExecs).toHaveLength(3);
    expect(
      oldRunExecs.every(
        (row) => row.createdAt.toISOString() === tHistoricalOld.toISOString(),
      ),
    ).toBe(true);

    // 6. Subsequent ingest > 1 hour later advances all cases while preserving first_seen_at.
    const tLater = new Date(tExactHour.getTime() + 90 * 60 * 1000);
    await ingestAt(8007, tLater, ["case-a", "case-b", "case-c"]);
    const afterLater = await readCaseTupleStates(prisma, workspace);
    const a6 = requireCaseState(afterLater, "case-a");
    const c6 = requireCaseState(afterLater, "case-c");
    expect(a6.lastSeenAt.toISOString()).toBe(tLater.toISOString());
    expect(a6.firstSeenAt.toISOString()).toBe(t0.toISOString());
    expect(c6.lastSeenAt.toISOString()).toBe(tLater.toISOString());
    expect(c6.firstSeenAt.toISOString()).toBe(t1.toISOString());

    const run1ExecCount = await prisma.testExecution.count({
      where: { runId: run1.runId },
    });
    expect(run1ExecCount).toBe(2);
  });
});

describe("test-engine test_cases concurrent and chunked sync", () => {
  it("resolves concurrent inserts of overlapping new cases and refreshes stale cases without deadlocks", async () => {
    if (handle === undefined) {
      throw new Error("Test database handle was not initialized");
    }
    const { prisma } = handle;
    const workspace = "@shepherdjerred/concurrent-cases";
    const t0 = new Date("2026-12-06T14:00:00.000Z");
    const repo = new PrismaTestEngineRepository(prisma, () => t0);

    const casesAsc = Array.from({ length: 50 }, (_, index) =>
      buildCaseInput(workspace, `concurrent-${String(index).padStart(2, "0")}`),
    );
    const casesDesc = [...casesAsc].reverse();

    const initialRuns = await Promise.all(
      [8101, 8102, 8103, 8104].map((pipelineNumber, idx) =>
        repo.ingestRun({
          pipelineNumber,
          workflow: "verify",
          commitSha: `conc-${String(pipelineNumber)}`,
          branch: "main",
          event: "push",
          status: "passed",
          durationMs: 1000,
          startedAt: t0.toISOString(),
          testCases: idx % 2 === 0 ? casesAsc : casesDesc,
        }),
      ),
    );

    const createdCases = await readCaseTupleStates(prisma, workspace);
    expect(createdCases.size).toBe(50);
    const expectedCaseIds = new Set(
      [...createdCases.values()].map((c) => c.id),
    );
    for (const run of initialRuns) {
      const execs = await prisma.testExecution.findMany({
        where: { runId: run.runId },
        select: { testCaseId: true },
      });
      expect(execs).toHaveLength(50);
      expect(new Set(execs.map((e) => e.testCaseId))).toEqual(expectedCaseIds);
    }

    // Concurrent stale refreshes 2 hours apart must finish without deadlocks and
    // settle at the latest timestamp regardless of commit ordering.
    const tPlus1h = new Date(t0.getTime() + 60 * 60 * 1000);
    const tPlus3h = new Date(t0.getTime() + 3 * 60 * 60 * 1000);
    await Promise.all([
      repo.ingestRun({
        pipelineNumber: 8105,
        workflow: "verify",
        commitSha: "conc-8105",
        branch: "main",
        event: "push",
        status: "passed",
        durationMs: 1000,
        startedAt: tPlus1h.toISOString(),
        testCases: casesDesc,
      }),
      repo.ingestRun({
        pipelineNumber: 8106,
        workflow: "verify",
        commitSha: "conc-8106",
        branch: "main",
        event: "push",
        status: "passed",
        durationMs: 1000,
        startedAt: tPlus3h.toISOString(),
        testCases: casesAsc,
      }),
    ]);

    const refreshedCases = await readCaseTupleStates(prisma, workspace);
    expect(refreshedCases.size).toBe(50);
    for (const row of refreshedCases.values()) {
      expect(row.firstSeenAt.toISOString()).toBe(t0.toISOString());
      expect(row.lastSeenAt.toISOString()).toBe(tPlus3h.toISOString());
    }
  });

  it("handles chunked multi-batch select, no-op skip, and stale update across INGEST_CHUNK_SIZE", async () => {
    if (handle === undefined) {
      throw new Error("Test database handle was not initialized");
    }
    const { prisma } = handle;
    const workspace = "@shepherdjerred/chunked-refresh";
    const t0 = new Date("2026-12-06T16:00:00.000Z");
    const repo = new PrismaTestEngineRepository(prisma, () => t0);
    const totalCases = 1050;
    const cases = Array.from({ length: totalCases }, (_, index) =>
      buildCaseInput(workspace, `chunk-${String(index).padStart(4, "0")}`),
    );

    await repo.ingestRun({
      pipelineNumber: 8201,
      workflow: "verify",
      commitSha: "chunk-1",
      branch: "main",
      event: "push",
      status: "passed",
      durationMs: 2000,
      startedAt: t0.toISOString(),
      testCases: cases,
    });
    const afterInitial = await readCaseTupleStates(prisma, workspace);
    expect(afterInitial.size).toBe(totalCases);

    // Within 1 hour: all 1050 rows remain untouched across 2 SELECT chunks.
    const tWithin = new Date(t0.getTime() + 15 * 60 * 1000);
    await repo.ingestRun({
      pipelineNumber: 8202,
      workflow: "verify",
      commitSha: "chunk-2",
      branch: "main",
      event: "push",
      status: "passed",
      durationMs: 2000,
      startedAt: tWithin.toISOString(),
      testCases: cases,
    });
    const afterWithin = await readCaseTupleStates(prisma, workspace);
    expect(afterWithin).toEqual(afterInitial);

    // >= 1 hour later: all 1050 rows advance across 2 UPDATE chunks.
    const tAfter = new Date(t0.getTime() + 65 * 60 * 1000);
    await repo.ingestRun({
      pipelineNumber: 8203,
      workflow: "verify",
      commitSha: "chunk-3",
      branch: "main",
      event: "push",
      status: "passed",
      durationMs: 2000,
      startedAt: tAfter.toISOString(),
      testCases: cases,
    });
    const afterRefresh = await readCaseTupleStates(prisma, workspace);
    expect(afterRefresh.size).toBe(totalCases);
    for (const row of afterRefresh.values()) {
      expect(row.firstSeenAt.toISOString()).toBe(t0.toISOString());
      expect(row.lastSeenAt.toISOString()).toBe(tAfter.toISOString());
    }
  });
});
