import { isFlakyExecution, percentile } from "./repository.ts";
import {
  TEST_CLASS_ORDER,
  parseTestClass,
  parseTriggerKind,
} from "@shepherdjerred/test-engine/shared/classification.ts";
import type {
  EvalSuiteSummary,
  TestClass,
  TriggerKind,
  WorkspaceClassRunSummary,
  WorkspaceCoverageRow,
  WorkspaceHealthRow,
} from "@shepherdjerred/test-engine/shared/ingest-schema.ts";
import {
  aggregateExecutionStatus,
  type MatrixRunExecutionInput,
  type MatrixRunInput,
} from "./repository-matrix.ts";

type WorkspaceAcc = {
  readonly workspace: string;
  readonly latestByClass: Map<TestClass, WorkspaceClassRunSummary>;
  readonly flakyCaseIds: Set<string>;
  readonly durations: number[];
  totalExecutions: number;
  unitCoveragePct: number | null;
  browserCoveragePct: number | null;
  extendedCoveragePct: number | null;
  readonly evals: WorkspaceHealthRow["evals"][number][];
};

export type WorkspaceAggregateStat = {
  readonly workspace: string;
  readonly totalExecutions: number;
  readonly flakyCount: number;
  readonly p95DurationMs: number;
};

export type WorkspaceLatestClassAggregate = {
  readonly workspace: string;
  readonly testClass: TestClass;
  readonly status: "passed" | "failed" | "flaky";
  readonly workflow: string;
  readonly trigger: TriggerKind;
  readonly runId: string;
  readonly caseCount: number;
  readonly startedAt: Date;
};

function ensureWorkspaceAcc(
  byWorkspace: Map<string, WorkspaceAcc>,
  workspace: string,
): WorkspaceAcc {
  let acc = byWorkspace.get(workspace);
  if (acc === undefined) {
    acc = {
      workspace,
      latestByClass: new Map(),
      flakyCaseIds: new Set(),
      durations: [],
      totalExecutions: 0,
      unitCoveragePct: null,
      browserCoveragePct: null,
      extendedCoveragePct: null,
      evals: [],
    };
    byWorkspace.set(workspace, acc);
  }
  return acc;
}

function recordRunExecutions(
  byWorkspace: Map<string, WorkspaceAcc>,
  run: MatrixRunInput,
): void {
  const runClass = parseTestClass(run.testClass);
  const trigger = parseTriggerKind(run.trigger);
  const grouped = new Map<
    string,
    {
      readonly workspace: string;
      readonly testClass: TestClass;
      readonly executions: MatrixRunExecutionInput[];
    }
  >();

  for (const exec of run.executions) {
    const acc = ensureWorkspaceAcc(byWorkspace, exec.workspace);
    acc.totalExecutions += 1;
    if (exec.status !== "skipped") {
      acc.durations.push(exec.durationMs);
    }
    if (isFlakyExecution(exec.status)) {
      acc.flakyCaseIds.add(exec.testCaseId);
    }

    const execClass: TestClass =
      exec.runner === "vitest-browser" ? "browser" : runClass;
    const key = `${exec.workspace}\0${execClass}`;
    const existing = grouped.get(key);
    if (existing === undefined) {
      grouped.set(key, {
        workspace: exec.workspace,
        testClass: execClass,
        executions: [exec],
      });
    } else {
      existing.executions.push(exec);
    }
  }

  for (const group of grouped.values()) {
    const acc = ensureWorkspaceAcc(byWorkspace, group.workspace);
    if (!acc.latestByClass.has(group.testClass)) {
      acc.latestByClass.set(group.testClass, {
        testClass: group.testClass,
        status: aggregateExecutionStatus(group.executions),
        workflow: run.workflow,
        trigger,
        runId: run.id,
        caseCount: group.executions.length,
        startedAt: run.startedAt.toISOString(),
      });
    }
  }
}

function attachCoverageAndEvals(
  byWorkspace: Map<string, WorkspaceAcc>,
  coverageRows: readonly WorkspaceCoverageRow[],
  evalSuites: readonly EvalSuiteSummary[],
): void {
  for (const cov of coverageRows) {
    const acc = ensureWorkspaceAcc(byWorkspace, cov.workspace);
    switch (cov.scope) {
      case "unit":
        acc.unitCoveragePct ??= cov.linePct;
        break;
      case "browser":
        acc.browserCoveragePct ??= cov.linePct;
        break;
      case "extended":
        acc.extendedCoveragePct ??= cov.linePct;
        break;
    }
  }

  for (const suite of evalSuites) {
    const acc = ensureWorkspaceAcc(byWorkspace, suite.workspace);
    acc.evals.push({
      suite: suite.suite,
      cadence: suite.cadence,
      status: suite.latestStatus,
      primaryMetricName: suite.primaryMetricName,
      primaryMetricValue: suite.primaryMetricValue,
      primaryMetricUnit: suite.primaryMetricUnit,
      primaryThreshold: suite.primaryThreshold,
      startedAt: suite.latestStartedAt,
      stale: suite.stale,
    });
  }
}

function finalizeWorkspaceRow(
  acc: WorkspaceAcc,
  metrics: {
    readonly flakyCount: number;
    readonly p95DurationMs: number;
    readonly totalExecutions: number;
  },
): WorkspaceHealthRow {
  const classes = TEST_CLASS_ORDER.flatMap((cls) => {
    const entry = acc.latestByClass.get(cls);
    return entry === undefined ? [] : [entry];
  });
  return {
    workspace: acc.workspace,
    classes,
    evals: acc.evals,
    unitCoveragePct: acc.unitCoveragePct,
    browserCoveragePct: acc.browserCoveragePct,
    extendedCoveragePct: acc.extendedCoveragePct,
    flakyCount: metrics.flakyCount,
    p95DurationMs: metrics.p95DurationMs,
    totalExecutions: metrics.totalExecutions,
  };
}

function sortWorkspaceHealthRows(
  rows: WorkspaceHealthRow[],
): WorkspaceHealthRow[] {
  return rows.sort((a, b) => {
    const scoreDiff =
      b.classes.length + b.evals.length - (a.classes.length + a.evals.length);
    return scoreDiff === 0 ? a.workspace.localeCompare(b.workspace) : scoreDiff;
  });
}

export function buildWorkspaceHealthFromAggregates(input: {
  readonly stats: readonly WorkspaceAggregateStat[];
  readonly latestClasses: readonly WorkspaceLatestClassAggregate[];
  readonly coverageRows: readonly WorkspaceCoverageRow[];
  readonly evalSuites: readonly EvalSuiteSummary[];
}): WorkspaceHealthRow[] {
  const byWorkspace = new Map<string, WorkspaceAcc>();
  const statsByWorkspace = new Map<string, WorkspaceAggregateStat>();

  for (const stat of input.stats) {
    ensureWorkspaceAcc(byWorkspace, stat.workspace);
    statsByWorkspace.set(stat.workspace, stat);
  }
  for (const entry of input.latestClasses) {
    const acc = ensureWorkspaceAcc(byWorkspace, entry.workspace);
    if (!acc.latestByClass.has(entry.testClass)) {
      acc.latestByClass.set(entry.testClass, {
        testClass: entry.testClass,
        status: entry.status,
        workflow: entry.workflow,
        trigger: entry.trigger,
        runId: entry.runId,
        caseCount: entry.caseCount,
        startedAt: entry.startedAt.toISOString(),
      });
    }
  }
  attachCoverageAndEvals(byWorkspace, input.coverageRows, input.evalSuites);

  return sortWorkspaceHealthRows(
    [...byWorkspace.values()].map((acc) => {
      const stat = statsByWorkspace.get(acc.workspace);
      return finalizeWorkspaceRow(acc, {
        flakyCount: stat?.flakyCount ?? 0,
        p95DurationMs: stat?.p95DurationMs ?? 0,
        totalExecutions: stat?.totalExecutions ?? 0,
      });
    }),
  );
}

export function buildWorkspaceHealthRows(input: {
  readonly runs: readonly MatrixRunInput[];
  readonly coverageRows: readonly WorkspaceCoverageRow[];
  readonly evalSuites: readonly EvalSuiteSummary[];
}): WorkspaceHealthRow[] {
  const byWorkspace = new Map<string, WorkspaceAcc>();
  const orderedRuns = [...input.runs].sort(
    (a, b) => b.startedAt.getTime() - a.startedAt.getTime(),
  );

  for (const run of orderedRuns) {
    recordRunExecutions(byWorkspace, run);
  }
  attachCoverageAndEvals(byWorkspace, input.coverageRows, input.evalSuites);

  return sortWorkspaceHealthRows(
    [...byWorkspace.values()].map((acc) => {
      const sortedDurations = [...acc.durations].sort((a, b) => a - b);
      return finalizeWorkspaceRow(acc, {
        flakyCount: acc.flakyCaseIds.size,
        p95DurationMs: percentile(sortedDurations, 95),
        totalExecutions: acc.totalExecutions,
      });
    }),
  );
}
