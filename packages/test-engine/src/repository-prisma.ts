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
  buildReadinessMatrix,
  buildWorkspaceHealthRows,
  type MatrixRunInput,
} from "./repository-matrix.ts";
import {
  ingestEvalInPrisma,
  ingestRunInPrisma,
} from "./repository-prisma-ingest.ts";
import {
  DEFAULT_LIMIT,
  buildOverviewSummary,
  computeFlakyRows,
  computeSlowestRows,
  percent,
  summarizeRunRow,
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

export class PrismaTestEngineRepository implements TestEngineRepository {
  private readonly prisma: PrismaClient;
  private readonly now: () => Date;

  constructor(prisma: PrismaClient, now: () => Date = () => new Date()) {
    this.prisma = prisma;
    this.now = now;
  }

  private findExecutionsInWindow(params: ListTestsParams) {
    const cutoff = windowCutoff(params.windowDays, this.now());
    return this.prisma.testExecution.findMany({
      where: {
        createdAt: { gte: cutoff },
        testCase: {
          ...(params.workspace === undefined
            ? {}
            : { workspace: params.workspace }),
          ...(params.runner === undefined ? {} : { runner: params.runner }),
        },
      },
      include: { testCase: true },
    });
  }

  private async fetchMatrixRunInputs(
    windowDays: WindowDays,
  ): Promise<MatrixRunInput[]> {
    const cutoff = windowCutoff(windowDays, this.now());
    const runs = await this.prisma.testRun.findMany({
      where: { startedAt: { gte: cutoff } },
      include: {
        coverageRun: { select: { totalLines: true, coveredLines: true } },
        executions: {
          select: {
            testCaseId: true,
            status: true,
            durationMs: true,
            retries: true,
            testCase: { select: { workspace: true, runner: true } },
          },
        },
      },
    });

    return runs.map((run) => ({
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
      executions: run.executions.map((exec) => ({
        testCaseId: exec.testCaseId,
        workspace: exec.testCase.workspace,
        runner: exec.testCase.runner,
        status: exec.status,
        durationMs: exec.durationMs,
        retries: exec.retries,
      })),
    }));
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
    const [runs, executions, coverageRuns, evalSuites, workspaceRows] =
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
        this.prisma.testExecution.findMany({
          where: {
            createdAt: { gte: cutoff },
            ...(trigger === undefined ? {} : { run: { trigger } }),
          },
          select: { testCaseId: true, status: true, retries: true },
        }),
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
        this.fetchAllEvalSuites(),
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

    return buildOverviewSummary({
      windowDays,
      runs,
      executions,
      coverageByScope,
      evalSuites,
      workspaces: workspaceRows.map((row) => row.workspace),
    });
  }

  async getReadinessMatrix(
    windowDays: WindowDays,
  ): Promise<ReadinessMatrixRow[]> {
    const [runs, evalSuites] = await Promise.all([
      this.fetchMatrixRunInputs(windowDays),
      this.fetchAllEvalSuites(),
    ]);
    return buildReadinessMatrix({ runs, evalSuites });
  }

  async getWorkspaceHealth(
    windowDays: WindowDays,
  ): Promise<WorkspaceHealthRow[]> {
    const [runs, coverageRows, evalSuites] = await Promise.all([
      this.fetchMatrixRunInputs(windowDays),
      this.fetchLatestCoverageRows(windowDays),
      this.fetchAllEvalSuites(),
    ]);
    return buildWorkspaceHealthRows({ runs, coverageRows, evalSuites });
  }

  async listFlakyTests(params: ListTestsParams): Promise<FlakyTestRow[]> {
    const executions = await this.findExecutionsInWindow(params);
    return computeFlakyRows(executions, params.limit ?? DEFAULT_LIMIT);
  }

  async listSlowestTests(params: ListTestsParams): Promise<SlowestTestRow[]> {
    const executions = await this.findExecutionsInWindow(params);
    return computeSlowestRows(executions, params.limit ?? DEFAULT_LIMIT);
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
        executions: { select: { status: true, retries: true } },
        coverageRun: {
          select: { scope: true, totalLines: true, coveredLines: true },
        },
      },
      orderBy: { startedAt: "desc" },
      take: params.limit ?? DEFAULT_LIMIT,
    });

    return runs.map((run) => summarizeRunRow(run));
  }

  async getRunDetail(id: string): Promise<RunDetail | null> {
    const run = await this.prisma.testRun.findUnique({
      where: { id },
      include: {
        executions: {
          include: { testCase: true },
          orderBy: [{ status: "asc" }, { durationMs: "desc" }],
        },
        coverageRun: { include: { workspaces: true } },
      },
    });
    if (run === null) {
      return null;
    }

    const executions: RunExecutionRow[] = run.executions.map((exec) => ({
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
      run: summarizeRunRow(run),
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
