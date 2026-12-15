import { describe, expect, test } from "vitest";
import { createRichSeededRepository } from "./fixtures-rich.ts";
import { buildSampleRuns, createSeededRepository } from "./fixtures.ts";
import { InMemoryTestEngineRepository } from "./repository-memory.ts";
import { percent, percentile } from "./repository.ts";
import {
  deriveCoverageScope,
  deriveTestClass,
  deriveTrigger,
} from "./shared/classification.ts";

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

  test("derives test class, trigger, and coverage scope deterministically", () => {
    expect(deriveTestClass("verify")).toBe("unit");
    expect(deriveTestClass("verify-extended")).toBe("integration");
    expect(deriveTestClass("verify-browser-coverage-nightly")).toBe("browser");
    expect(deriveTestClass("playwright-e2e")).toBe("e2e");
    expect(deriveTestClass("alert-dashboard-sqlite")).toBe("smoke");
    expect(deriveTestClass("docker-e2e")).toBe("smoke");
    expect(deriveTestClass("paper-smoke-nightly")).toBe("smoke");
    expect(deriveTestClass("design-audit-nightly")).toBe("design-audit");
    expect(deriveTestClass("scout-design-audit-nightly")).toBe("design-audit");

    expect(deriveTrigger("verify", "pull_request", "feat/x")).toBe("pr");
    expect(deriveTrigger("verify", "push", "main")).toBe("main");
    expect(deriveTrigger("verify-extended", "manual", "main")).toBe("nightly");
    expect(deriveTrigger("paper-smoke-nightly", "push", "main")).toBe(
      "nightly",
    );
    expect(deriveTrigger("local-xcode", "local", "feat/x")).toBe("local");

    expect(deriveCoverageScope("verify-coverage-nightly")).toBe("unit");
    expect(deriveCoverageScope("verify-browser-coverage-nightly")).toBe(
      "browser",
    );
    expect(deriveCoverageScope("verify-extended")).toBe("extended");
  });

  test("computes readiness matrix and workspace health across classes", async () => {
    const { repository } = await createRichSeededRepository(fixedNow);

    const matrix = await repository.getReadinessMatrix(14);
    const browserRow = matrix.find((row) => row.testClass === "browser");
    expect(browserRow?.cells.main.status).toBe("passed");
    expect(browserRow?.cells.main.latestCaseCount).toBe(1);
    expect(browserRow?.cells.nightly.status).toBe("passed");
    expect(browserRow?.cells.nightly.latestLineCoveragePct).toBe(76.4);

    const e2eRow = matrix.find((row) => row.testClass === "e2e");
    expect(e2eRow?.cells.main.status).toBe("passed");
    expect(e2eRow?.cells.main.latestCaseCount).toBe(1);

    const smokeRow = matrix.find((row) => row.testClass === "smoke");
    expect(smokeRow?.cells.main.status).toBe("passed");

    const evalsRow = matrix.find((row) => row.testClass === "evals");
    expect(evalsRow?.cells.nightly.status).toBe("scheduled");
    expect(evalsRow?.cells.local.status).toBe("passed");

    const workspaces = await repository.getWorkspaceHealth(14);
    const alertWs = workspaces.find(
      (ws) => ws.workspace === "@shepherdjerred/alert-dashboard",
    );
    expect(alertWs?.classes.map((cls) => cls.testClass)).toEqual([
      "browser",
      "e2e",
      "smoke",
    ]);
    expect(alertWs?.browserCoveragePct).toBe(76.4);

    const trackerWs = workspaces.find(
      (ws) => ws.workspace === "@shepherdjerred/tracker",
    );
    expect(trackerWs?.unitCoveragePct).toBe(84);
    expect(trackerWs?.extendedCoveragePct).toBe(68);
  });

  test("isolates 3-scope coverage, tracks eval scorecards, and filters runs", async () => {
    const { repository, evalRunIds } =
      await createRichSeededRepository(fixedNow);

    const unitTrends = await repository.getCoverageTrends(14, "unit");
    expect(unitTrends).toHaveLength(3);
    const browserTrends = await repository.getCoverageTrends(14, "browser");
    expect(browserTrends).toHaveLength(1);
    expect(browserTrends[0]?.scope).toBe("browser");
    const extTrends = await repository.getCoverageTrends(14, "extended");
    expect(extTrends).toHaveLength(1);
    expect(extTrends[0]?.scope).toBe("extended");

    const comparison = await repository.getCoverageComparison(14);
    const trackerComp = comparison.find(
      (row) => row.workspace === "@shepherdjerred/tracker",
    );
    expect(trackerComp?.unitLinePct).toBe(84);
    expect(trackerComp?.extendedLinePct).toBe(68);
    expect(trackerComp?.browserLinePct).toBeNull();

    const suites = await repository.listEvalSuites(14);
    expect(suites).toHaveLength(2);
    const lanePriors = suites.find((s) => s.suite === "scout-lane-priors");
    expect(lanePriors?.stale).toBe(false);
    expect(lanePriors?.cadence).toBe("scheduled");
    const voice = suites.find((s) => s.suite === "streambot-voice-corpus");
    expect(voice?.stale).toBe(true);

    const evalDetail = await repository.getEvalRunDetail(evalRunIds[0] ?? "");
    expect(evalDetail?.metrics).toHaveLength(2);
    expect(evalDetail?.cases).toHaveLength(2);

    const nightlyRuns = await repository.listRuns({ trigger: "nightly" });
    expect(nightlyRuns).toHaveLength(2);
    const smokeRuns = await repository.listRuns({ testClass: "smoke" });
    expect(smokeRuns).toHaveLength(1);
    expect(smokeRuns[0]?.workflow).toBe("alert-dashboard-sqlite");
  });
});
