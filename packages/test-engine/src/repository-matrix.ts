import { isFlakyExecution, percent, percentile } from "./repository.ts";
import {
  TEST_CLASS_ORDER,
  parseTestClass,
  parseTriggerKind,
} from "./shared/classification.ts";
import type {
  EvalSuiteSummary,
  ReadinessMatrixCell,
  ReadinessMatrixClass,
  ReadinessMatrixRow,
  TestClass,
  TriggerKind,
  WorkspaceClassRunSummary,
  WorkspaceCoverageRow,
  WorkspaceHealthRow,
} from "./shared/ingest-schema.ts";

export type MatrixRunExecutionInput = {
  readonly testCaseId: string;
  readonly workspace: string;
  readonly runner: string;
  readonly status: string;
  readonly durationMs: number;
  readonly retries: number;
};

export type MatrixRunInput = {
  readonly id: string;
  readonly pipelineNumber: number;
  readonly workflow: string;
  readonly testClass: string;
  readonly trigger: string;
  readonly status: string;
  readonly durationMs: number;
  readonly startedAt: Date;
  readonly lineCoveragePct: number | null;
  readonly executions: readonly MatrixRunExecutionInput[];
};

type CellContribution = {
  readonly testClass: TestClass;
  readonly trigger: TriggerKind;
  readonly status: "passed" | "failed" | "flaky";
  readonly runId: string;
  readonly pipelineNumber: number;
  readonly workflow: string;
  readonly startedAt: Date;
  readonly caseCount: number;
  readonly durationMs: number;
  readonly lineCoveragePct: number | null;
};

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

function normalizeRunStatus(status: string): "passed" | "failed" | "flaky" {
  if (status === "failed" || status === "cancelled") {
    return "failed";
  }
  if (status === "flaky") {
    return "flaky";
  }
  return "passed";
}

function aggregateExecutionStatus(
  executions: readonly {
    readonly status: string;
    readonly retries: number;
  }[],
): "passed" | "failed" | "flaky" {
  let hasFlaky = false;
  for (const exec of executions) {
    if (exec.status === "failed") {
      return "failed";
    }
    if (isFlakyExecution(exec.status, exec.retries)) {
      hasFlaky = true;
    }
  }
  return hasFlaky ? "flaky" : "passed";
}

function makeEmptyCell(
  testClass: ReadinessMatrixClass,
  trigger: TriggerKind,
): ReadinessMatrixCell {
  return {
    testClass,
    trigger,
    status: "unscheduled",
    passRate: null,
    runCount: 0,
    passedCount: 0,
    failedCount: 0,
    flakyCount: 0,
    latestRunId: null,
    latestPipelineNumber: null,
    latestWorkflow: null,
    latestStartedAt: null,
    latestCaseCount: 0,
    latestDurationMs: null,
    latestLineCoveragePct: null,
    workflows: [],
  };
}

function summarizeContributions(
  testClass: TestClass,
  trigger: TriggerKind,
  items: readonly CellContribution[],
): ReadinessMatrixCell {
  if (items.length === 0) {
    return makeEmptyCell(testClass, trigger);
  }
  const ordered = [...items].sort(
    (a, b) => b.startedAt.getTime() - a.startedAt.getTime(),
  );
  const latest = ordered[0];
  if (latest === undefined) {
    return makeEmptyCell(testClass, trigger);
  }

  let passedCount = 0;
  let failedCount = 0;
  let flakyCount = 0;
  const workflows = new Set<string>();
  for (const item of ordered) {
    workflows.add(item.workflow);
    if (item.status === "passed") {
      passedCount += 1;
    } else if (item.status === "failed") {
      failedCount += 1;
    } else {
      flakyCount += 1;
    }
  }

  return {
    testClass,
    trigger,
    status: latest.status,
    passRate: percent(passedCount, ordered.length),
    runCount: ordered.length,
    passedCount,
    failedCount,
    flakyCount,
    latestRunId: latest.runId,
    latestPipelineNumber: latest.pipelineNumber,
    latestWorkflow: latest.workflow,
    latestStartedAt: latest.startedAt.toISOString(),
    latestCaseCount: latest.caseCount,
    latestDurationMs: latest.durationMs,
    latestLineCoveragePct: latest.lineCoveragePct,
    workflows: [...workflows].sort((a, b) => a.localeCompare(b)),
  };
}

function buildEvalMatrixCell(
  trigger: TriggerKind,
  suites: readonly EvalSuiteSummary[],
): ReadinessMatrixCell {
  if (suites.length === 0) {
    return makeEmptyCell("evals", trigger);
  }
  const ordered = [...suites].sort(
    (a, b) =>
      new Date(b.latestStartedAt).getTime() -
      new Date(a.latestStartedAt).getTime(),
  );
  const latest = ordered[0];
  if (latest === undefined) {
    return makeEmptyCell("evals", trigger);
  }

  let passedCount = 0;
  let failedCount = 0;
  let totalRuns = 0;
  for (const suite of ordered) {
    totalRuns += suite.runCount;
    if (suite.latestStatus === "passed") {
      passedCount += 1;
    } else {
      failedCount += 1;
    }
  }

  const status: ReadinessMatrixCell["status"] =
    failedCount > 0 ? "failed" : trigger === "nightly" ? "scheduled" : "passed";

  return {
    testClass: "evals",
    trigger,
    status,
    passRate: percent(passedCount, ordered.length),
    runCount: totalRuns,
    passedCount,
    failedCount,
    flakyCount: 0,
    latestRunId: latest.latestRunId,
    latestPipelineNumber: null,
    latestWorkflow: latest.suite,
    latestStartedAt: latest.latestStartedAt,
    latestCaseCount: ordered.length,
    latestDurationMs: null,
    latestLineCoveragePct: null,
    workflows: ordered
      .map((item) => item.suite)
      .sort((a, b) => a.localeCompare(b)),
  };
}

export function buildReadinessMatrix(input: {
  readonly runs: readonly MatrixRunInput[];
  readonly evalSuites: readonly EvalSuiteSummary[];
}): ReadinessMatrixRow[] {
  const buckets = new Map<string, CellContribution[]>();
  const pushContribution = (contribution: CellContribution): void => {
    const key = `${contribution.testClass}\0${contribution.trigger}`;
    const existing = buckets.get(key);
    if (existing === undefined) {
      buckets.set(key, [contribution]);
    } else {
      existing.push(contribution);
    }
  };

  for (const run of input.runs) {
    const testClass = parseTestClass(run.testClass);
    const trigger = parseTriggerKind(run.trigger);
    const browserExecs = run.executions.filter(
      (exec) => exec.runner === "vitest-browser",
    );
    const nonBrowserExecs = run.executions.filter(
      (exec) => exec.runner !== "vitest-browser",
    );

    if (testClass === "e2e" && browserExecs.length > 0) {
      pushContribution({
        testClass: "browser",
        trigger,
        status: aggregateExecutionStatus(browserExecs),
        runId: run.id,
        pipelineNumber: run.pipelineNumber,
        workflow: run.workflow,
        startedAt: run.startedAt,
        caseCount: browserExecs.length,
        durationMs: run.durationMs,
        lineCoveragePct: null,
      });

      if (nonBrowserExecs.length > 0) {
        pushContribution({
          testClass: "e2e",
          trigger,
          status: aggregateExecutionStatus(nonBrowserExecs),
          runId: run.id,
          pipelineNumber: run.pipelineNumber,
          workflow: run.workflow,
          startedAt: run.startedAt,
          caseCount: nonBrowserExecs.length,
          durationMs: run.durationMs,
          lineCoveragePct: run.lineCoveragePct,
        });
      }
      continue;
    }

    pushContribution({
      testClass,
      trigger,
      status: normalizeRunStatus(run.status),
      runId: run.id,
      pipelineNumber: run.pipelineNumber,
      workflow: run.workflow,
      startedAt: run.startedAt,
      caseCount: run.executions.length,
      durationMs: run.durationMs,
      lineCoveragePct: run.lineCoveragePct,
    });
  }

  const cellFor = (
    testClass: TestClass,
    trigger: TriggerKind,
  ): ReadinessMatrixCell =>
    summarizeContributions(
      testClass,
      trigger,
      buckets.get(`${testClass}\0${trigger}`) ?? [],
    );

  const rows: ReadinessMatrixRow[] = TEST_CLASS_ORDER.map((testClass) => ({
    testClass,
    cells: {
      pr: cellFor(testClass, "pr"),
      main: cellFor(testClass, "main"),
      nightly: cellFor(testClass, "nightly"),
      local: cellFor(testClass, "local"),
    },
  }));

  const scheduledEvals = input.evalSuites.filter(
    (suite) => suite.cadence === "scheduled",
  );
  const manualEvals = input.evalSuites.filter(
    (suite) => suite.cadence === "manual",
  );
  rows.push({
    testClass: "evals",
    cells: {
      pr: makeEmptyCell("evals", "pr"),
      main: makeEmptyCell("evals", "main"),
      nightly: buildEvalMatrixCell("nightly", scheduledEvals),
      local: buildEvalMatrixCell("local", manualEvals),
    },
  });

  return rows;
}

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
    if (isFlakyExecution(exec.status, exec.retries)) {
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

  return [...byWorkspace.values()]
    .map((acc): WorkspaceHealthRow => {
      const sortedDurations = [...acc.durations].sort((a, b) => a - b);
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
        flakyCount: acc.flakyCaseIds.size,
        p95DurationMs: percentile(sortedDurations, 95),
        totalExecutions: acc.totalExecutions,
      };
    })
    .sort((a, b) => {
      const scoreDiff =
        b.classes.length + b.evals.length - (a.classes.length + a.evals.length);
      return scoreDiff === 0
        ? a.workspace.localeCompare(b.workspace)
        : scoreDiff;
    });
}
