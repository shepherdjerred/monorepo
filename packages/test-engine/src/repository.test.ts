import { describe, expect, test } from "vitest";
import { buildSampleRuns, createSeededRepository } from "./fixtures.ts";
import { InMemoryTestEngineRepository } from "./repository-memory.ts";
import { percent, percentile } from "./repository.ts";

describe("math helpers", () => {
  test("percent handles zero denominator and rounds to 1 decimal", () => {
    expect(percent(0, 0)).toBe(0);
    expect(percent(2, 3)).toBe(66.7);
    expect(percent(4, 4)).toBe(100);
  });

  test("percentile computes nearest-rank p50 and p95", () => {
    expect(percentile([], 50)).toBe(0);
    expect(percentile([10, 20, 30, 40, 50], 50)).toBe(30);
    expect(percentile([10, 20, 30, 40, 50], 95)).toBe(50);
  });
});

describe("InMemoryTestEngineRepository", () => {
  const fixedNow = new Date("2026-12-06T20:00:00.000Z");

  test("ingests runs idempotently by (pipelineNumber, workflow)", async () => {
    const repo = new InMemoryTestEngineRepository(() => fixedNow);
    const [sample] = buildSampleRuns(fixedNow);
    if (sample === undefined) {
      throw new Error("Expected at least one sample run");
    }

    const first = await repo.ingestRun(sample);
    expect(first.created).toBe(true);
    expect(first.testCasesIngested).toBe(3);
    expect(first.coverageWorkspacesIngested).toBe(2);

    const second = await repo.ingestRun({
      ...sample,
      status: "flaky",
      durationMs: 155_000,
    });
    expect(second.created).toBe(false);
    expect(second.runId).toBe(first.runId);

    const runs = await repo.listRuns({});
    expect(runs).toHaveLength(1);
    expect(runs[0]?.status).toBe("flaky");
    expect(runs[0]?.durationMs).toBe(155_000);
  });

  test("computes overview, flakes, slowest tests, coverage, and run detail", async () => {
    const { repository, runIds } = await createSeededRepository(fixedNow);

    const summary = await repository.getOverviewSummary(14);
    expect(summary.totalRuns).toBe(3);
    expect(summary.passedRuns).toBe(2);
    expect(summary.failedRuns).toBe(1);
    expect(summary.runPassRate).toBe(66.7);
    expect(summary.flakyTestCount).toBe(1);
    expect(summary.latestLineCoveragePct).toBe(83.9);

    const flakes = await repository.listFlakyTests({ windowDays: 14 });
    expect(flakes).toHaveLength(1);
    expect(flakes[0]?.workspace).toBe("@shepherdjerred/golink");
    expect(flakes[0]?.flakyExecutions).toBe(2);
    expect(flakes[0]?.totalExecutions).toBe(3);
    expect(flakes[0]?.flakeRate).toBe(66.7);

    const slowest = await repository.listSlowestTests({ windowDays: 14 });
    expect(slowest[0]?.workspace).toBe("@shepherdjerred/delivery");
    expect(slowest[0]?.p95DurationMs).toBe(9100);
    expect(slowest[0]?.p50DurationMs).toBe(8400);

    const trends = await repository.getCoverageTrends(14);
    expect(trends).toHaveLength(3);
    expect(trends.map((t) => t.pipelineNumber)).toEqual([410, 411, 412]);

    const byWorkspace = await repository.getCoverageByWorkspace(14);
    expect(byWorkspace.map((ws) => ws.workspace)).toEqual([
      "@shepherdjerred/golink",
      "@shepherdjerred/tracker",
      "packages/tasknotes-windows",
    ]);

    const latestRunId = runIds[2];
    if (latestRunId === undefined) {
      throw new Error("Missing runId");
    }
    const detail = await repository.getRunDetail(latestRunId);
    expect(detail).not.toBeNull();
    expect(detail?.run.pipelineNumber).toBe(412);
    expect(detail?.executions).toHaveLength(4);
    expect(detail?.coverage?.workspaces).toHaveLength(3);
  });
});
