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
  type MatrixRunInput,
} from "./repository-matrix.ts";
import { buildWorkspaceHealthRows } from "./repository-workspaces.ts";
import {
  createMemoryStore,
  ingestEvalIntoStore,
  ingestRunIntoStore,
  summarizeStoredExecutions,
  type CoverageOfRun,
} from "./repository-memory-store.ts";
import { summarizeRunRow } from "./repository-runs.ts";
import {
  DEFAULT_LIMIT,
  buildOverviewSummary,
  computeFlakyRows,
  computeSlowestRows,
  percent,
  windowCutoff,
  type ExecutionWithCase,
  type ListEvalRunsParams,
  type ListRunsParams,
  type ListTestsParams,
  type TestEngineRepository,
} from "./repository.ts";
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

export class InMemoryTestEngineRepository implements TestEngineRepository {
  private readonly store = createMemoryStore();
  private readonly now: () => Date;

  constructor(now: () => Date = () => new Date()) {
    this.now = now;
  }

  private collectCoverageInWindow(
    windowDays: WindowDays,
    scope?: CoverageScope,
  ): CoverageOfRun[] {
    const cutoff = windowCutoff(windowDays, this.now()).getTime();
    const pairs: CoverageOfRun[] = [];
    for (const cov of this.store.coverageByRunId.values()) {
      if (scope !== undefined && cov.scope !== scope) {
        continue;
      }
      const run = this.store.runs.get(cov.runId);
      if (run !== undefined && run.startedAt.getTime() >= cutoff) {
        pairs.push({ cov, run });
      }
    }
    return pairs;
  }

  private collectMatrixRunInputs(windowDays: WindowDays): MatrixRunInput[] {
    const cutoff = windowCutoff(windowDays, this.now()).getTime();
    const runsInWindow = [...this.store.runs.values()].filter(
      (run) => run.startedAt.getTime() >= cutoff,
    );

    const execsByRun = new Map<
      string,
      MatrixRunInput["executions"][number][]
    >();
    for (const exec of this.store.executions) {
      const tc = this.store.cases.get(exec.testCaseId);
      if (tc === undefined) {
        continue;
      }
      const entry = {
        testCaseId: exec.testCaseId,
        workspace: tc.workspace,
        runner: tc.runner,
        status: exec.status,
        durationMs: exec.durationMs,
      };
      const list = execsByRun.get(exec.runId);
      if (list === undefined) {
        execsByRun.set(exec.runId, [entry]);
      } else {
        list.push(entry);
      }
    }

    return runsInWindow.map((run) => {
      const cov = this.store.coverageByRunId.get(run.id);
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
          cov === undefined ? null : percent(cov.coveredLines, cov.totalLines),
        executions: execsByRun.get(run.id) ?? [],
      };
    });
  }

  private collectLatestCoverageRowsAcrossScopes(
    windowDays: WindowDays,
    scope?: CoverageScope,
  ): WorkspaceCoverageRow[] {
    const ordered = this.collectCoverageInWindow(windowDays, scope).sort(
      (a, b) => b.run.startedAt.getTime() - a.run.startedAt.getTime(),
    );

    const latest = new Map<string, WorkspaceCoverageRow>();
    for (const { cov, run } of ordered) {
      for (const ws of cov.workspaces) {
        const key = `${cov.scope}\0${ws.workspace}\0${ws.format}`;
        if (!latest.has(key)) {
          latest.set(
            key,
            toWorkspaceCoverageRow(ws, cov.scope, run.id, run.startedAt),
          );
        }
      }
    }

    return [...latest.values()].sort((a, b) =>
      a.workspace.localeCompare(b.workspace),
    );
  }

  ingestRun(payload: IngestRunPayload): Promise<IngestRunResult> {
    return Promise.resolve(ingestRunIntoStore(this.store, payload, this.now()));
  }

  ingestEval(payload: IngestEvalPayload): Promise<IngestEvalResult> {
    return Promise.resolve(
      ingestEvalIntoStore(this.store, payload, this.now()),
    );
  }

  getOverviewSummary(
    windowDays: WindowDays,
    trigger?: TriggerKind,
  ): Promise<OverviewSummary> {
    const cutoff = windowCutoff(windowDays, this.now()).getTime();
    const runs = [...this.store.runs.values()].filter(
      (run) =>
        run.startedAt.getTime() >= cutoff &&
        (trigger === undefined || run.trigger === trigger),
    );
    const coverageEntries = this.collectCoverageInWindow(windowDays).map(
      ({ cov, run }) => ({
        scope: cov.scope,
        totalLines: cov.totalLines,
        coveredLines: cov.coveredLines,
        workspaceCount: cov.workspaces.length,
        runId: run.id,
        startedAt: run.startedAt,
      }),
    );
    const coverageByScope = buildCoverageScopeSummaries(coverageEntries);
    const evalSuites = buildEvalSuiteSummaries(
      [...this.store.evalRuns.values()],
      this.now(),
    );
    const workspaces = [
      ...new Set([...this.store.cases.values()].map((tc) => tc.workspace)),
    ].sort((a, b) => a.localeCompare(b));

    return Promise.resolve(
      buildOverviewSummary({
        windowDays,
        runs,
        coverageByScope,
        evalSuites,
        workspaces,
      }),
    );
  }

  getOverviewExecutionStats(
    windowDays: WindowDays,
    trigger?: TriggerKind,
  ): Promise<OverviewExecutionStats> {
    const cutoff = windowCutoff(windowDays, this.now());
    const stats = summarizeStoredExecutions(this.store, cutoff, trigger);
    return Promise.resolve(stats);
  }

  getReadinessMatrix(windowDays: WindowDays): Promise<ReadinessMatrixRow[]> {
    const runs = this.collectMatrixRunInputs(windowDays);
    const evalSuites = buildEvalSuiteSummaries(
      [...this.store.evalRuns.values()],
      this.now(),
    );
    return Promise.resolve(buildReadinessMatrix({ runs, evalSuites }));
  }

  getWorkspaceHealth(windowDays: WindowDays): Promise<WorkspaceHealthRow[]> {
    const runs = this.collectMatrixRunInputs(windowDays);
    const coverageRows = this.collectLatestCoverageRowsAcrossScopes(windowDays);
    const evalSuites = buildEvalSuiteSummaries(
      [...this.store.evalRuns.values()],
      this.now(),
    );
    return Promise.resolve(
      buildWorkspaceHealthRows({ runs, coverageRows, evalSuites }),
    );
  }

  private filterExecutions(params: ListTestsParams): ExecutionWithCase[] {
    const cutoff = windowCutoff(params.windowDays, this.now()).getTime();
    const matched: ExecutionWithCase[] = [];
    for (const exec of this.store.executions) {
      if (exec.createdAt.getTime() < cutoff) {
        continue;
      }
      const tc = this.store.cases.get(exec.testCaseId);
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

  getCoverageTrends(
    windowDays: WindowDays,
    scope: CoverageScope = "unit",
  ): Promise<CoverageTrendPoint[]> {
    const points = this.collectCoverageInWindow(windowDays, scope)
      .sort((a, b) => a.run.startedAt.getTime() - b.run.startedAt.getTime())
      .map(({ cov, run }) => toCoverageTrendPoint(cov, run));
    return Promise.resolve(points);
  }

  getCoverageByWorkspace(
    windowDays: WindowDays,
    scope: CoverageScope = "unit",
  ): Promise<WorkspaceCoverageRow[]> {
    return Promise.resolve(
      this.collectLatestCoverageRowsAcrossScopes(windowDays, scope),
    );
  }

  getCoverageComparison(
    windowDays: WindowDays,
  ): Promise<WorkspaceCoverageComparisonRow[]> {
    return Promise.resolve(
      buildWorkspaceCoverageComparison(
        this.collectLatestCoverageRowsAcrossScopes(windowDays),
      ),
    );
  }

  listRuns(params: ListRunsParams): Promise<RunSummaryRow[]> {
    const runs = [...this.store.runs.values()]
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
        if (params.testClass !== undefined) {
          const matchesDirect = run.testClass === params.testClass;
          const matchesMixedBrowser =
            params.testClass === "browser" &&
            run.testClass === "e2e" &&
            this.store.executions.some(
              (exec) =>
                exec.runId === run.id &&
                this.store.cases.get(exec.testCaseId)?.runner ===
                  "vitest-browser",
            );
          if (!matchesDirect && !matchesMixedBrowser) {
            return false;
          }
        }
        if (params.trigger !== undefined && run.trigger !== params.trigger) {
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
          executions: this.store.executions.filter(
            (exec) => exec.runId === run.id,
          ),
          coverageRun: this.store.coverageByRunId.get(run.id) ?? null,
        }),
      ),
    );
  }

  getRunDetail(id: string): Promise<RunDetail | null> {
    const run = this.store.runs.get(id);
    if (run === undefined) {
      return Promise.resolve(null);
    }

    const runExecs = this.store.executions.filter((exec) => exec.runId === id);
    const cov = this.store.coverageByRunId.get(id) ?? null;

    const executions: RunExecutionRow[] = runExecs
      .map((exec) => {
        const tc = this.store.cases.get(exec.testCaseId);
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

  listEvalSuites(windowDays: WindowDays): Promise<EvalSuiteSummary[]> {
    return Promise.resolve(
      buildEvalSuiteSummaries(
        [...this.store.evalRuns.values()],
        this.now(),
        windowDays,
      ),
    );
  }

  listEvalRuns(params: ListEvalRunsParams): Promise<EvalRunSummary[]> {
    const matched = [...this.store.evalRuns.values()]
      .filter((run) => {
        if (params.suite !== undefined && run.suite !== params.suite) {
          return false;
        }
        if (
          params.workspace !== undefined &&
          run.workspace !== params.workspace
        ) {
          return false;
        }
        if (params.cadence !== undefined && run.cadence !== params.cadence) {
          return false;
        }
        if (params.status !== undefined && run.status !== params.status) {
          return false;
        }
        return true;
      })
      .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())
      .slice(0, params.limit ?? DEFAULT_LIMIT);

    return Promise.resolve(matched.map((run) => summarizeEvalRun(run)));
  }

  getEvalRunDetail(id: string): Promise<EvalRunDetail | null> {
    const run = this.store.evalRuns.get(id);
    if (run === undefined) {
      return Promise.resolve(null);
    }
    return Promise.resolve(buildEvalRunDetail(run));
  }
}
