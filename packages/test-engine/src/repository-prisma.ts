import type { PrismaClient } from "#generated/prisma/client.ts";
import {
  buildCoverageScopeSummaries,
  buildRunCoverageDetail,
  buildWorkspaceCoverageComparison,
  toCoverageTrendPoint,
  toWorkspaceCoverageRow,
} from "./repository-coverage.ts";
import {
  buildEvalRunDetail,
  buildEvalSuiteSummaries,
  summarizeEvalRun,
} from "./repository-evals.ts";
import {
  buildReadinessMatrixFromAggregates,
  type MatrixRunAggregateInput,
} from "./repository-matrix.ts";
import { buildWorkspaceHealthFromAggregates } from "./repository-workspaces.ts";
import {
  ingestEvalInPrisma,
  ingestRunInPrisma,
} from "./repository-prisma-ingest.ts";
import {
  EMPTY_RUN_COUNTS,
  queryFlakyTests,
  queryMatrixRunGroups,
  queryOverviewExecutionStats,
  queryRunExecutionCounts,
  querySlowestTests,
  queryWorkspaceLatestClasses,
  queryWorkspaceStats,
} from "./repository-prisma-queries.ts";
import { summarizeRunRowFromCounts } from "./repository-runs.ts";
import {
  DEFAULT_LIMIT,
  buildOverviewSummaryFromStats,
  percent,
  windowCutoff,
  type ListEvalRunsParams,
  type ListRunsParams,
  type ListTestsParams,
  type TestEngineRepository,
} from "./repository.ts";
import { parseCoverageScope } from "./shared/classification.ts";
import type {
  CoverageScope,
  CoverageTrendPoint,
  EvalRunDetail,
  EvalRunSummary,
  EvalSuiteSummary,
  FlakyTestRow,
  IngestEvalPayload,
  IngestEvalResult,
  IngestRunPayload,
  IngestRunResult,
  OverviewSummary,
  ReadinessMatrixRow,
  RunDetail,
  RunExecutionRow,
  RunSummaryRow,
  SlowestTestRow,
  TriggerKind,
  WindowDays,
  WorkspaceCoverageComparisonRow,
  WorkspaceCoverageRow,
  WorkspaceHealthRow,
} from "./shared/ingest-schema.ts";

export const MAX_RUN_DETAIL_EXECUTIONS = 1000;

export class PrismaTestEngineRepository implements TestEngineRepository {
  private readonly prisma: PrismaClient;
  private readonly now: () => Date;

  constructor(prisma: PrismaClient, now: () => Date = () => new Date()) {
    this.prisma = prisma;
    this.now = now;
  }

  private async fetchLatestCoverageRows(
    windowDays: WindowDays,
    scope?: CoverageScope,
  ): Promise<WorkspaceCoverageRow[]> {
    const cutoff = windowCutoff(windowDays, this.now());
    const rows = await this.prisma.workspaceCoverage.findMany({
      where: {
        coverageRun: {
          ...(scope === undefined ? {} : { scope }),
          run: { startedAt: { gte: cutoff } },
        },
      },
      include: { coverageRun: { include: { run: true } } },
      orderBy: { coverageRun: { run: { startedAt: "desc" } } },
    });

    const latestByWorkspace = new Map<string, WorkspaceCoverageRow>();
    for (const row of rows) {
      const resolvedScope = parseCoverageScope(row.coverageRun.scope);
      const key = `${resolvedScope}\0${row.workspace}\0${row.format}`;
      if (!latestByWorkspace.has(key)) {
        latestByWorkspace.set(
          key,
          toWorkspaceCoverageRow(
            row,
            resolvedScope,
            row.coverageRun.runId,
            row.coverageRun.run.startedAt,
          ),
        );
      }
    }

    return [...latestByWorkspace.values()].sort((a, b) =>
      a.workspace.localeCompare(b.workspace),
    );
  }

  private async fetchAllEvalSuites(
    windowDays?: WindowDays,
  ): Promise<EvalSuiteSummary[]> {
    const evalRuns = await this.prisma.evalRun.findMany({
      include: { cases: { select: { status: true } } },
      orderBy: { startedAt: "asc" },
    });
    return buildEvalSuiteSummaries(evalRuns, this.now(), windowDays);
  }

  ingestRun(payload: IngestRunPayload): Promise<IngestRunResult> {
    return ingestRunInPrisma(this.prisma, payload, this.now());
  }

  ingestEval(payload: IngestEvalPayload): Promise<IngestEvalResult> {
    return ingestEvalInPrisma(this.prisma, payload, this.now());
  }

  async getOverviewSummary(
    windowDays: WindowDays,
    trigger?: TriggerKind,
  ): Promise<OverviewSummary> {
    const cutoff = windowCutoff(windowDays, this.now());
    const [runs, executionStats, coverageRuns, evalSuites, workspaceRows] =
      await Promise.all([
        this.prisma.testRun.findMany({
          where: {
            startedAt: { gte: cutoff },
            ...(trigger === undefined ? {} : { trigger }),
          },
          select: {
            workflow: true,
            trigger: true,
            status: true,
            durationMs: true,
            startedAt: true,
          },
        }),
        queryOverviewExecutionStats(this.prisma, cutoff, trigger),
        this.prisma.coverageRun.findMany({
          where: { run: { startedAt: { gte: cutoff } } },
          select: {
            scope: true,
            totalLines: true,
            coveredLines: true,
            runId: true,
            run: { select: { startedAt: true } },
            _count: { select: { workspaces: true } },
          },
        }),
        this.fetchAllEvalSuites(windowDays),
        this.prisma.testCase.findMany({
          select: { workspace: true },
          distinct: ["workspace"],
          orderBy: { workspace: "asc" },
        }),
      ]);

    const coverageByScope = buildCoverageScopeSummaries(
      coverageRuns.map((item) => ({
        scope: item.scope,
        totalLines: item.totalLines,
        coveredLines: item.coveredLines,
        workspaceCount: item._count.workspaces,
        runId: item.runId,
        startedAt: item.run.startedAt,
      })),
    );

    return buildOverviewSummaryFromStats({
      windowDays,
      runs,
      executionStats,
      coverageByScope,
      evalSuites,
      workspaces: workspaceRows.map((row) => row.workspace),
    });
  }

  async getReadinessMatrix(
    windowDays: WindowDays,
  ): Promise<ReadinessMatrixRow[]> {
    const cutoff = windowCutoff(windowDays, this.now());
    const [runs, groupsByRun, evalSuites] = await Promise.all([
      this.prisma.testRun.findMany({
        where: { startedAt: { gte: cutoff } },
        select: {
          id: true,
          pipelineNumber: true,
          workflow: true,
          testClass: true,
          trigger: true,
          status: true,
          durationMs: true,
          startedAt: true,
          coverageRun: { select: { totalLines: true, coveredLines: true } },
        },
      }),
      queryMatrixRunGroups(this.prisma, cutoff),
      this.fetchAllEvalSuites(windowDays),
    ]);

    const aggregateRuns: MatrixRunAggregateInput[] = runs.map((run) => {
      const groups = groupsByRun.get(run.id);
      return {
        id: run.id,
        pipelineNumber: run.pipelineNumber,
        workflow: run.workflow,
        testClass: run.testClass,
        trigger: run.trigger,
        status: run.status,
        durationMs: run.durationMs,
        startedAt: run.startedAt,
        lineCoveragePct:
          run.coverageRun === null
            ? null
            : percent(run.coverageRun.coveredLines, run.coverageRun.totalLines),
        totalCases: groups?.totalCases ?? 0,
        browserGroup: groups?.browserGroup ?? null,
        nonBrowserGroup: groups?.nonBrowserGroup ?? null,
      };
    });

    return buildReadinessMatrixFromAggregates({
      runs: aggregateRuns,
      evalSuites,
    });
  }

  async getWorkspaceHealth(
    windowDays: WindowDays,
  ): Promise<WorkspaceHealthRow[]> {
    const cutoff = windowCutoff(windowDays, this.now());
    const [stats, latestClasses, coverageRows, evalSuites] = await Promise.all([
      queryWorkspaceStats(this.prisma, cutoff),
      queryWorkspaceLatestClasses(this.prisma, cutoff),
      this.fetchLatestCoverageRows(windowDays),
      this.fetchAllEvalSuites(windowDays),
    ]);
    return buildWorkspaceHealthFromAggregates({
      stats,
      latestClasses,
      coverageRows,
      evalSuites,
    });
  }

  listFlakyTests(params: ListTestsParams): Promise<FlakyTestRow[]> {
    const cutoff = windowCutoff(params.windowDays, this.now());
    return queryFlakyTests(this.prisma, {
      cutoff,
      ...(params.workspace === undefined
        ? {}
        : { workspace: params.workspace }),
      ...(params.runner === undefined ? {} : { runner: params.runner }),
      limit: params.limit ?? DEFAULT_LIMIT,
    });
  }

  listSlowestTests(params: ListTestsParams): Promise<SlowestTestRow[]> {
    const cutoff = windowCutoff(params.windowDays, this.now());
    return querySlowestTests(this.prisma, {
      cutoff,
      ...(params.workspace === undefined
        ? {}
        : { workspace: params.workspace }),
      ...(params.runner === undefined ? {} : { runner: params.runner }),
      limit: params.limit ?? DEFAULT_LIMIT,
    });
  }

  async getCoverageTrends(
    windowDays: WindowDays,
    scope: CoverageScope = "unit",
  ): Promise<CoverageTrendPoint[]> {
    const cutoff = windowCutoff(windowDays, this.now());
    const rows = await this.prisma.coverageRun.findMany({
      where: {
        scope,
        run: { startedAt: { gte: cutoff } },
      },
      include: { run: true },
      orderBy: { run: { startedAt: "asc" } },
    });

    return rows.map((row) => toCoverageTrendPoint(row, row.run));
  }

  getCoverageByWorkspace(
    windowDays: WindowDays,
    scope: CoverageScope = "unit",
  ): Promise<WorkspaceCoverageRow[]> {
    return this.fetchLatestCoverageRows(windowDays, scope);
  }

  async getCoverageComparison(
    windowDays: WindowDays,
  ): Promise<WorkspaceCoverageComparisonRow[]> {
    const rows = await this.fetchLatestCoverageRows(windowDays);
    return buildWorkspaceCoverageComparison(rows);
  }

  async listRuns(params: ListRunsParams): Promise<RunSummaryRow[]> {
    const runs = await this.prisma.testRun.findMany({
      where: {
        ...(params.workflow === undefined ? {} : { workflow: params.workflow }),
        ...(params.branch === undefined ? {} : { branch: params.branch }),
        ...(params.status === undefined ? {} : { status: params.status }),
        ...(params.testClass === undefined
          ? {}
          : params.testClass === "browser"
            ? {
                OR: [
                  { testClass: "browser" },
                  {
                    testClass: "e2e",
                    executions: {
                      some: { testCase: { runner: "vitest-browser" } },
                    },
                  },
                ],
              }
            : { testClass: params.testClass }),
        ...(params.trigger === undefined ? {} : { trigger: params.trigger }),
      },
      include: {
        coverageRun: {
          select: { scope: true, totalLines: true, coveredLines: true },
        },
      },
      orderBy: { startedAt: "desc" },
      take: params.limit ?? DEFAULT_LIMIT,
    });

    const countsByRun = await queryRunExecutionCounts(
      this.prisma,
      runs.map((run) => run.id),
    );

    return runs.map((run) =>
      summarizeRunRowFromCounts({
        ...run,
        counts: countsByRun.get(run.id) ?? EMPTY_RUN_COUNTS,
      }),
    );
  }

  async getRunDetail(id: string): Promise<RunDetail | null> {
    const run = await this.prisma.testRun.findUnique({
      where: { id },
      include: {
        coverageRun: { include: { workspaces: true } },
      },
    });
    if (run === null) {
      return null;
    }

    const [countsByRun, execRows] = await Promise.all([
      queryRunExecutionCounts(this.prisma, [id]),
      this.prisma.testExecution.findMany({
        where: { runId: id },
        include: { testCase: true },
        orderBy: [{ status: "asc" }, { durationMs: "desc" }],
        take: MAX_RUN_DETAIL_EXECUTIONS,
      }),
    ]);

    const executions: RunExecutionRow[] = execRows.map((exec) => ({
      id: exec.id,
      testCaseId: exec.testCaseId,
      workspace: exec.testCase.workspace,
      suiteName: exec.testCase.suiteName,
      caseName: exec.testCase.caseName,
      filePath: exec.testCase.filePath,
      runner: exec.testCase.runner,
      status: exec.status,
      durationMs: exec.durationMs,
      retries: exec.retries,
      failureKind: exec.failureKind,
      failureMessage: exec.failureMessage,
    }));

    return {
      run: summarizeRunRowFromCounts({
        ...run,
        counts: countsByRun.get(id) ?? EMPTY_RUN_COUNTS,
      }),
      coverage: buildRunCoverageDetail(run.coverageRun, run.id, run.startedAt),
      executions,
    };
  }

  listEvalSuites(windowDays: WindowDays): Promise<EvalSuiteSummary[]> {
    return this.fetchAllEvalSuites(windowDays);
  }

  async listEvalRuns(params: ListEvalRunsParams): Promise<EvalRunSummary[]> {
    const runs = await this.prisma.evalRun.findMany({
      where: {
        ...(params.suite === undefined ? {} : { suite: params.suite }),
        ...(params.workspace === undefined
          ? {}
          : { workspace: params.workspace }),
        ...(params.cadence === undefined ? {} : { cadence: params.cadence }),
        ...(params.status === undefined ? {} : { status: params.status }),
      },
      include: { cases: { select: { status: true } } },
      orderBy: { startedAt: "desc" },
      take: params.limit ?? DEFAULT_LIMIT,
    });

    return runs.map((run) => summarizeEvalRun(run));
  }

  async getEvalRunDetail(id: string): Promise<EvalRunDetail | null> {
    const run = await this.prisma.evalRun.findUnique({
      where: { id },
      include: {
        metrics: { orderBy: { name: "asc" } },
        cases: { orderBy: { caseName: "asc" } },
      },
    });
    if (run === null) {
      return null;
    }
    return buildEvalRunDetail(run);
  }
}
