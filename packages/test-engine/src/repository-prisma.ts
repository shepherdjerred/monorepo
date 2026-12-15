import type { PrismaClient } from "#generated/prisma/client.ts";
import {
  buildRunCoverageDetail,
  sumCoverageTotals,
  toCoverageTrendPoint,
  toWorkspaceCoverageRow,
} from "./repository-coverage.ts";
import {
  DEFAULT_LIMIT,
  buildOverviewSummary,
  computeFlakyRows,
  computeSlowestRows,
  summarizeRunRow,
  windowCutoff,
  type ListRunsParams,
  type ListTestsParams,
  type TestEngineRepository,
} from "./repository.ts";
import type {
  CoverageTrendPoint,
  FlakyTestRow,
  IngestRunPayload,
  IngestRunResult,
  OverviewSummary,
  RunDetail,
  RunExecutionRow,
  RunSummaryRow,
  SlowestTestRow,
  WindowDays,
  WorkspaceCoverageRow,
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

  async ingestRun(payload: IngestRunPayload): Promise<IngestRunResult> {
    const startedAt = new Date(payload.startedAt);
    const now = this.now();

    return this.prisma.$transaction(
      async (tx) => {
        const existing = await tx.testRun.findUnique({
          where: {
            pipelineNumber_workflow: {
              pipelineNumber: payload.pipelineNumber,
              workflow: payload.workflow,
            },
          },
          select: { id: true },
        });

        const run = await tx.testRun.upsert({
          where: {
            pipelineNumber_workflow: {
              pipelineNumber: payload.pipelineNumber,
              workflow: payload.workflow,
            },
          },
          create: {
            pipelineNumber: payload.pipelineNumber,
            workflow: payload.workflow,
            commitSha: payload.commitSha,
            branch: payload.branch,
            event: payload.event,
            prNumber: payload.prNumber ?? null,
            status: payload.status,
            durationMs: payload.durationMs,
            startedAt,
            s3Prefix: payload.s3Prefix ?? null,
            ingestedAt: now,
          },
          update: {
            commitSha: payload.commitSha,
            branch: payload.branch,
            event: payload.event,
            prNumber: payload.prNumber ?? null,
            status: payload.status,
            durationMs: payload.durationMs,
            startedAt,
            s3Prefix: payload.s3Prefix ?? null,
            ingestedAt: now,
          },
        });

        await tx.testExecution.deleteMany({ where: { runId: run.id } });

        const uniqueCases = new Map<
          string,
          (typeof payload.testCases)[number]
        >();
        for (const tc of payload.testCases) {
          const key = `${tc.workspace}\0${tc.suiteName}\0${tc.caseName}`;
          if (!uniqueCases.has(key)) {
            uniqueCases.set(key, tc);
          }
        }

        const caseIdByKey = new Map<string, string>();
        if (uniqueCases.size > 0) {
          await tx.testCase.createMany({
            data: [...uniqueCases.values()].map((tc) => ({
              workspace: tc.workspace,
              suiteName: tc.suiteName,
              caseName: tc.caseName,
              filePath: tc.filePath ?? null,
              runner: tc.runner,
              firstSeenAt: startedAt,
              lastSeenAt: startedAt,
            })),
            skipDuplicates: true,
          });

          const workspaces = [
            ...new Set([...uniqueCases.values()].map((tc) => tc.workspace)),
          ];
          const existingCases = await tx.testCase.findMany({
            where: { workspace: { in: workspaces } },
            select: {
              id: true,
              workspace: true,
              suiteName: true,
              caseName: true,
            },
          });
          for (const row of existingCases) {
            const key = `${row.workspace}\0${row.suiteName}\0${row.caseName}`;
            if (uniqueCases.has(key)) {
              caseIdByKey.set(key, row.id);
            }
          }

          const matchedIds = [...caseIdByKey.values()];
          if (matchedIds.length > 0) {
            await tx.testCase.updateMany({
              where: { id: { in: matchedIds } },
              data: { lastSeenAt: startedAt },
            });
          }
        }

        if (payload.testCases.length > 0) {
          await tx.testExecution.createMany({
            data: payload.testCases.map((tc) => {
              const key = `${tc.workspace}\0${tc.suiteName}\0${tc.caseName}`;
              const testCaseId = caseIdByKey.get(key);
              if (testCaseId === undefined) {
                throw new Error(`Missing testCaseId for ${key}`);
              }
              return {
                runId: run.id,
                testCaseId,
                status: tc.status,
                durationMs: tc.durationMs,
                retries: tc.retries,
                failureKind: tc.failureKind ?? null,
                failureMessage: tc.failureMessage ?? null,
                createdAt: startedAt,
              };
            }),
          });
        }

        let coverageWorkspacesIngested = 0;
        if (payload.coverage !== undefined) {
          await tx.coverageRun.deleteMany({ where: { runId: run.id } });
          if (payload.coverage.length > 0) {
            const totals = sumCoverageTotals(payload.coverage);
            await tx.coverageRun.create({
              data: {
                runId: run.id,
                ...totals,
                createdAt: startedAt,
                workspaces: {
                  create: payload.coverage.map((item) => ({
                    workspace: item.workspace,
                    format: item.format,
                    linesTotal: item.linesTotal,
                    linesCovered: item.linesCovered,
                    functionsTotal: item.functionsTotal,
                    functionsCovered: item.functionsCovered,
                    branchesTotal: item.branchesTotal,
                    branchesCovered: item.branchesCovered,
                    s3Key: item.s3Key ?? null,
                  })),
                },
              },
            });
            coverageWorkspacesIngested = payload.coverage.length;
          }
        }

        return {
          runId: run.id,
          created: existing === null,
          testCasesIngested: payload.testCases.length,
          coverageWorkspacesIngested,
        };
      },
      { timeout: 60_000, maxWait: 10_000 },
    );
  }

  async getOverviewSummary(windowDays: WindowDays): Promise<OverviewSummary> {
    const cutoff = windowCutoff(windowDays, this.now());
    const [runs, executions, latestCoverage, workspaceRows] = await Promise.all(
      [
        this.prisma.testRun.findMany({
          where: { startedAt: { gte: cutoff } },
          select: { status: true, durationMs: true },
        }),
        this.prisma.testExecution.findMany({
          where: { createdAt: { gte: cutoff } },
          select: { testCaseId: true, status: true, retries: true },
        }),
        this.prisma.coverageRun.findFirst({
          where: { run: { startedAt: { gte: cutoff } } },
          orderBy: { run: { startedAt: "desc" } },
          select: { totalLines: true, coveredLines: true },
        }),
        this.prisma.testCase.findMany({
          select: { workspace: true },
          distinct: ["workspace"],
          orderBy: { workspace: "asc" },
        }),
      ],
    );

    return buildOverviewSummary({
      windowDays,
      runs,
      executions,
      latestCoverage,
      workspaces: workspaceRows.map((row) => row.workspace),
    });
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
  ): Promise<CoverageTrendPoint[]> {
    const cutoff = windowCutoff(windowDays, this.now());
    const rows = await this.prisma.coverageRun.findMany({
      where: { run: { startedAt: { gte: cutoff } } },
      include: { run: true },
      orderBy: { run: { startedAt: "asc" } },
    });

    return rows.map((row) => toCoverageTrendPoint(row, row.run));
  }

  async getCoverageByWorkspace(
    windowDays: WindowDays,
  ): Promise<WorkspaceCoverageRow[]> {
    const cutoff = windowCutoff(windowDays, this.now());
    const rows = await this.prisma.workspaceCoverage.findMany({
      where: { coverageRun: { run: { startedAt: { gte: cutoff } } } },
      include: { coverageRun: { include: { run: true } } },
      orderBy: { coverageRun: { run: { startedAt: "desc" } } },
    });

    const latestByWorkspace = new Map<string, WorkspaceCoverageRow>();
    for (const row of rows) {
      const key = `${row.workspace}\0${row.format}`;
      if (!latestByWorkspace.has(key)) {
        latestByWorkspace.set(
          key,
          toWorkspaceCoverageRow(
            row,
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

  async listRuns(params: ListRunsParams): Promise<RunSummaryRow[]> {
    const runs = await this.prisma.testRun.findMany({
      where: {
        ...(params.workflow === undefined ? {} : { workflow: params.workflow }),
        ...(params.branch === undefined ? {} : { branch: params.branch }),
        ...(params.status === undefined ? {} : { status: params.status }),
      },
      include: {
        executions: { select: { status: true, retries: true } },
        coverageRun: { select: { totalLines: true, coveredLines: true } },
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
}
