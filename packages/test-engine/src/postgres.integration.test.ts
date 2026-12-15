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
} from "./fixtures-rich.ts";
import { buildSampleRuns } from "./fixtures.ts";
import { PrismaTestEngineRepository } from "./repository-prisma.ts";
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

describe("test-engine PostgreSQL integration", () => {
  it("ingests runs idempotently and answers overview, flakes, slowest, coverage, and run detail queries", async () => {
    if (handle === undefined) {
      throw new Error("Test database handle was not initialized");
    }

    const fixedNow = new Date("2026-12-06T20:00:00.000Z");
    const repo = new PrismaTestEngineRepository(handle.prisma, () => fixedNow);
    const app = createApp({
      repository: repo,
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
  });
});
