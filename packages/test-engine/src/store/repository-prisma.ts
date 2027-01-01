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
import { buildWorkspaceHealthFromAggregates } from "./repository-workspaces.ts";
import {
  ingestEvalInPrisma,
  ingestRunInPrisma,
} from "./repository-prisma-ingest.ts";
import { ExecutionReads } from "@shepherdjerred/test-engine/reads/executions.ts";
import { loadReadinessMatrix } from "@shepherdjerred/test-engine/reads/matrix.ts";
import { SharedRead } from "@shepherdjerred/test-engine/reads/shared-read.ts";
import {
  EMPTY_RUN_COUNTS,
  queryRunExecutionCounts,
  queryWorkspaceNames,
} from "./repository-prisma-queries.ts";
import { summarizeRunRowFromCounts } from "./repository-runs.ts";
import {
  DEFAULT_LIMIT,
  buildOverviewSummary,
  windowCutoff,
  type ListEvalRunsParams,
  type ListRunsParams,
  type ListTestsParams,
  type TestEngineRepository,
} from "./repository.ts";
import { parseCoverageScope } from "@shepherdjerred/test-engine/shared/classification.ts";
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
} from "@shepherdjerred/test-engine/shared/ingest-schema.ts";
import type { OverviewExecutionStats } from "@shepherdjerred/test-engine/shared/execution-stats.ts";

export const MAX_RUN_DETAIL_EXECUTIONS = 1000;

export class PrismaTestEngineRepository implements TestEngineRepository {
  private readonly prisma: PrismaClient;
  private readonly now: () => Date;
  private readonly executions: ExecutionReads;
  private readonly matrixReads = new SharedRead<ReadinessMatrixRow[]>();
  private readonly workspaceReads = new SharedRead<WorkspaceHealthRow[]>();

  constructor(prisma: PrismaClient, now: () => Date = () => new Date()) {
    this.prisma = prisma;
    this.now = now;
    this.executions = new ExecutionReads(prisma, now);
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

  getOverviewExecutionStats(
    windowDays: WindowDays,
    trigger?: TriggerKind,
    signal?: AbortSignal,
  ): Promise<OverviewExecutionStats> {
    return this.executions.stats(windowDays, trigger, signal);
  }

  async getOverviewSummary(
    windowDays: WindowDays,
    trigger?: TriggerKind,
  ): Promise<OverviewSummary> {
    const cutoff = windowCutoff(windowDays, this.now());
    const [runs, coverageRuns, evalSuites, workspaces] = await Promise.all([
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
      queryWorkspaceNames(this.prisma),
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
      coverageByScope,
      evalSuites,
      workspaces,
    });
  }

  getReadinessMatrix(
    windowDays: WindowDays,
    signal?: AbortSignal,
  ): Promise<ReadinessMatrixRow[]> {
    return this.matrixReads.run(String(windowDays), signal, async (shared) =>
      loadReadinessMatrix(this.prisma, shared, {
        cutoff: windowCutoff(windowDays, this.now()),
        evalSuites: await this.fetchAllEvalSuites(windowDays),
      }),
    );
  }

  getWorkspaceHealth(
    windowDays: WindowDays,
    signal?: AbortSignal,
  ): Promise<WorkspaceHealthRow[]> {
    return this.workspaceReads.run(String(windowDays), signal, (shared) =>
      this.loadWorkspaceHealth(shared, windowDays),
    );
  }

  private async loadWorkspaceHealth(
    signal: AbortSignal,
    windowDays: WindowDays,
  ): Promise<WorkspaceHealthRow[]> {
    const [executions, coverageRows, evalSuites] = await Promise.all([
      this.executions.workspaces(windowDays, signal),
      this.fetchLatestCoverageRows(windowDays),
      this.fetchAllEvalSuites(windowDays),
    ]);
    return buildWorkspaceHealthFromAggregates({
      ...executions,
      coverageRows,
      evalSuites,
    });
  }

  listFlakyTests(
    params: ListTestsParams,
    signal?: AbortSignal,
  ): Promise<FlakyTestRow[]> {
    return this.executions.flakyTests(params, signal);
  }

  listSlowestTests(
    params: ListTestsParams,
    signal?: AbortSignal,
  ): Promise<SlowestTestRow[]> {
    return this.executions.slowestTests(params, signal);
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
