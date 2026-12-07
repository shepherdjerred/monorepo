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
  type ExecutionWithCase,
  type ListRunsParams,
  type ListTestsParams,
  type TestEngineRepository,
} from "./repository.ts";
import type {
  CoverageTrendPoint,
  FlakyTestRow,
  IngestRunPayload,
  IngestRunResult,
  IngestTestCase,
  OverviewSummary,
  RunDetail,
  RunExecutionRow,
  RunSummaryRow,
  SlowestTestRow,
  WindowDays,
  WorkspaceCoverageRow,
} from "./shared/ingest-schema.ts";

type StoredRun = {
  id: string;
  pipelineNumber: number;
  workflow: string;
  commitSha: string;
  branch: string;
  event: string;
  prNumber: number | null;
  status: string;
  durationMs: number;
  startedAt: Date;
  s3Prefix: string | null;
  ingestedAt: Date;
};

type StoredCase = {
  id: string;
  workspace: string;
  suiteName: string;
  caseName: string;
  filePath: string | null;
  runner: string;
  firstSeenAt: Date;
  lastSeenAt: Date;
};

type StoredExecution = {
  id: string;
  runId: string;
  testCaseId: string;
  status: string;
  durationMs: number;
  retries: number;
  failureKind: string | null;
  failureMessage: string | null;
  createdAt: Date;
};

type StoredWorkspaceCoverage = {
  id: string;
  workspace: string;
  format: string;
  linesTotal: number;
  linesCovered: number;
  functionsTotal: number;
  functionsCovered: number;
  branchesTotal: number;
  branchesCovered: number;
  s3Key: string | null;
};

type StoredCoverageRun = {
  id: string;
  runId: string;
  totalLines: number;
  coveredLines: number;
  totalFunctions: number;
  coveredFunctions: number;
  totalBranches: number;
  coveredBranches: number;
  createdAt: Date;
  workspaces: StoredWorkspaceCoverage[];
};

export class InMemoryTestEngineRepository implements TestEngineRepository {
  private readonly runs = new Map<string, StoredRun>();
  private readonly runIdByPipelineWorkflow = new Map<string, string>();
  private readonly cases = new Map<string, StoredCase>();
  private readonly caseIdByKey = new Map<string, string>();
  private executions: StoredExecution[] = [];
  private readonly coverageByRunId = new Map<string, StoredCoverageRun>();
  private readonly now: () => Date;

  constructor(now: () => Date = () => new Date()) {
    this.now = now;
  }

  private upsertCase(tc: IngestTestCase, startedAt: Date): string {
    const key = `${tc.workspace}\0${tc.suiteName}\0${tc.caseName}`;
    const existingId = this.caseIdByKey.get(key);
    if (existingId === undefined) {
      const caseId = crypto.randomUUID();
      this.caseIdByKey.set(key, caseId);
      this.cases.set(caseId, {
        id: caseId,
        workspace: tc.workspace,
        suiteName: tc.suiteName,
        caseName: tc.caseName,
        filePath: tc.filePath ?? null,
        runner: tc.runner,
        firstSeenAt: startedAt,
        lastSeenAt: startedAt,
      });
      return caseId;
    }

    const existing = this.cases.get(existingId);
    if (existing !== undefined) {
      existing.filePath = tc.filePath ?? null;
      existing.runner = tc.runner;
      if (startedAt.getTime() >= existing.lastSeenAt.getTime()) {
        existing.lastSeenAt = startedAt;
      }
      if (startedAt.getTime() < existing.firstSeenAt.getTime()) {
        existing.firstSeenAt = startedAt;
      }
    }
    return existingId;
  }

  private collectCoverageInWindow(
    windowDays: WindowDays,
  ): { readonly cov: StoredCoverageRun; readonly run: StoredRun }[] {
    const cutoff = windowCutoff(windowDays, this.now()).getTime();
    const pairs: {
      readonly cov: StoredCoverageRun;
      readonly run: StoredRun;
    }[] = [];
    for (const cov of this.coverageByRunId.values()) {
      const run = this.runs.get(cov.runId);
      if (run !== undefined && run.startedAt.getTime() >= cutoff) {
        pairs.push({ cov, run });
      }
    }
    return pairs;
  }

  ingestRun(payload: IngestRunPayload): Promise<IngestRunResult> {
    const startedAt = new Date(payload.startedAt);
    const now = this.now();
    const runKey = `${String(payload.pipelineNumber)}\0${payload.workflow}`;
    const existingId = this.runIdByPipelineWorkflow.get(runKey);
    const created = existingId === undefined;
    const runId = existingId ?? crypto.randomUUID();

    this.runs.set(runId, {
      id: runId,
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
    });
    this.runIdByPipelineWorkflow.set(runKey, runId);

    this.executions = this.executions.filter((exec) => exec.runId !== runId);

    for (const tc of payload.testCases) {
      const caseId = this.upsertCase(tc, startedAt);
      this.executions.push({
        id: crypto.randomUUID(),
        runId,
        testCaseId: caseId,
        status: tc.status,
        durationMs: tc.durationMs,
        retries: tc.retries,
        failureKind: tc.failureKind ?? null,
        failureMessage: tc.failureMessage ?? null,
        createdAt: startedAt,
      });
    }

    let coverageWorkspacesIngested = 0;
    if (payload.coverage !== undefined) {
      this.coverageByRunId.delete(runId);
      if (payload.coverage.length > 0) {
        const totals = sumCoverageTotals(payload.coverage);
        this.coverageByRunId.set(runId, {
          id: crypto.randomUUID(),
          runId,
          ...totals,
          createdAt: startedAt,
          workspaces: payload.coverage.map((item) => ({
            id: crypto.randomUUID(),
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
        });
        coverageWorkspacesIngested = payload.coverage.length;
      }
    }

    return Promise.resolve({
      runId,
      created,
      testCasesIngested: payload.testCases.length,
      coverageWorkspacesIngested,
    });
  }

  getOverviewSummary(windowDays: WindowDays): Promise<OverviewSummary> {
    const cutoff = windowCutoff(windowDays, this.now()).getTime();
    const runs = [...this.runs.values()].filter(
      (run) => run.startedAt.getTime() >= cutoff,
    );
    const executions = this.executions.filter(
      (exec) => exec.createdAt.getTime() >= cutoff,
    );
    const latestCov = this.collectCoverageInWindow(windowDays).sort(
      (a, b) => b.run.startedAt.getTime() - a.run.startedAt.getTime(),
    )[0];
    const workspaces = [
      ...new Set([...this.cases.values()].map((tc) => tc.workspace)),
    ].sort((a, b) => a.localeCompare(b));

    return Promise.resolve(
      buildOverviewSummary({
        windowDays,
        runs,
        executions,
        latestCoverage: latestCov?.cov ?? null,
        workspaces,
      }),
    );
  }

  private filterExecutions(params: ListTestsParams): ExecutionWithCase[] {
    const cutoff = windowCutoff(params.windowDays, this.now()).getTime();
    const matched: ExecutionWithCase[] = [];
    for (const exec of this.executions) {
      if (exec.createdAt.getTime() < cutoff) {
        continue;
      }
      const tc = this.cases.get(exec.testCaseId);
      if (tc === undefined) {
        continue;
      }
      if (params.workspace !== undefined && tc.workspace !== params.workspace) {
        continue;
      }
      if (params.runner !== undefined && tc.runner !== params.runner) {
        continue;
      }
      matched.push({ ...exec, testCase: tc });
    }
    return matched;
  }

  listFlakyTests(params: ListTestsParams): Promise<FlakyTestRow[]> {
    return Promise.resolve(
      computeFlakyRows(
        this.filterExecutions(params),
        params.limit ?? DEFAULT_LIMIT,
      ),
    );
  }

  listSlowestTests(params: ListTestsParams): Promise<SlowestTestRow[]> {
    return Promise.resolve(
      computeSlowestRows(
        this.filterExecutions(params),
        params.limit ?? DEFAULT_LIMIT,
      ),
    );
  }

  getCoverageTrends(windowDays: WindowDays): Promise<CoverageTrendPoint[]> {
    const points = this.collectCoverageInWindow(windowDays)
      .sort((a, b) => a.run.startedAt.getTime() - b.run.startedAt.getTime())
      .map(({ cov, run }) => toCoverageTrendPoint(cov, run));
    return Promise.resolve(points);
  }

  getCoverageByWorkspace(
    windowDays: WindowDays,
  ): Promise<WorkspaceCoverageRow[]> {
    const ordered = this.collectCoverageInWindow(windowDays).sort(
      (a, b) => b.run.startedAt.getTime() - a.run.startedAt.getTime(),
    );

    const latest = new Map<string, WorkspaceCoverageRow>();
    for (const { cov, run } of ordered) {
      for (const ws of cov.workspaces) {
        const key = `${ws.workspace}\0${ws.format}`;
        if (!latest.has(key)) {
          latest.set(key, toWorkspaceCoverageRow(ws, run.id, run.startedAt));
        }
      }
    }

    return Promise.resolve(
      [...latest.values()].sort((a, b) =>
        a.workspace.localeCompare(b.workspace),
      ),
    );
  }

  listRuns(params: ListRunsParams): Promise<RunSummaryRow[]> {
    const runs = [...this.runs.values()]
      .filter((run) => {
        if (params.workflow !== undefined && run.workflow !== params.workflow) {
          return false;
        }
        if (params.branch !== undefined && run.branch !== params.branch) {
          return false;
        }
        if (params.status !== undefined && run.status !== params.status) {
          return false;
        }
        return true;
      })
      .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())
      .slice(0, params.limit ?? DEFAULT_LIMIT);

    return Promise.resolve(
      runs.map((run) =>
        summarizeRunRow({
          ...run,
          executions: this.executions.filter((exec) => exec.runId === run.id),
          coverageRun: this.coverageByRunId.get(run.id) ?? null,
        }),
      ),
    );
  }

  getRunDetail(id: string): Promise<RunDetail | null> {
    const run = this.runs.get(id);
    if (run === undefined) {
      return Promise.resolve(null);
    }

    const runExecs = this.executions.filter((exec) => exec.runId === id);
    const cov = this.coverageByRunId.get(id) ?? null;

    const executions: RunExecutionRow[] = runExecs
      .map((exec) => {
        const tc = this.cases.get(exec.testCaseId);
        if (tc === undefined) {
          throw new Error(`Missing test case ${exec.testCaseId}`);
        }
        return {
          id: exec.id,
          testCaseId: exec.testCaseId,
          workspace: tc.workspace,
          suiteName: tc.suiteName,
          caseName: tc.caseName,
          filePath: tc.filePath,
          runner: tc.runner,
          status: exec.status,
          durationMs: exec.durationMs,
          retries: exec.retries,
          failureKind: exec.failureKind,
          failureMessage: exec.failureMessage,
        };
      })
      .sort((a, b) => {
        const cmp = a.status.localeCompare(b.status);
        return cmp === 0 ? b.durationMs - a.durationMs : cmp;
      });

    return Promise.resolve({
      run: summarizeRunRow({
        ...run,
        executions: runExecs,
        coverageRun: cov,
      }),
      coverage: buildRunCoverageDetail(cov, run.id, run.startedAt),
      executions,
    });
  }
}
