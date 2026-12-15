import { isFlakyExecution, percent } from "./repository.ts";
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

export type MatrixRunGroupSummary = {
  readonly caseCount: number;
  readonly status: "passed" | "failed" | "flaky";
};

export type MatrixRunAggregateInput = {
  readonly id: string;
  readonly pipelineNumber: number;
  readonly workflow: string;
  readonly testClass: string;
  readonly trigger: string;
  readonly status: string;
  readonly durationMs: number;
  readonly startedAt: Date;
  readonly lineCoveragePct: number | null;
  readonly totalCases: number;
  readonly browserGroup: MatrixRunGroupSummary | null;
  readonly nonBrowserGroup: MatrixRunGroupSummary | null;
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

function normalizeRunStatus(status: string): "passed" | "failed" | "flaky" {
  if (status === "failed" || status === "cancelled") {
    return "failed";
  }
  if (status === "flaky") {
    return "flaky";
  }
  return "passed";
}

export function aggregateExecutionStatus(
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

export function buildReadinessMatrixFromAggregates(input: {
  readonly runs: readonly MatrixRunAggregateInput[];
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

    if (
      testClass === "e2e" &&
      run.browserGroup !== null &&
      run.browserGroup.caseCount > 0
    ) {
      pushContribution({
        testClass: "browser",
        trigger,
        status: run.browserGroup.status,
        runId: run.id,
        pipelineNumber: run.pipelineNumber,
        workflow: run.workflow,
        startedAt: run.startedAt,
        caseCount: run.browserGroup.caseCount,
        durationMs: run.durationMs,
        lineCoveragePct: null,
      });

      if (run.nonBrowserGroup !== null && run.nonBrowserGroup.caseCount > 0) {
        pushContribution({
          testClass: "e2e",
          trigger,
          status: run.nonBrowserGroup.status,
          runId: run.id,
          pipelineNumber: run.pipelineNumber,
          workflow: run.workflow,
          startedAt: run.startedAt,
          caseCount: run.nonBrowserGroup.caseCount,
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
      caseCount: run.totalCases,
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

export function buildReadinessMatrix(input: {
  readonly runs: readonly MatrixRunInput[];
  readonly evalSuites: readonly EvalSuiteSummary[];
}): ReadinessMatrixRow[] {
  const aggregateRuns: MatrixRunAggregateInput[] = input.runs.map((run) => {
    const browserExecs = run.executions.filter(
      (exec) => exec.runner === "vitest-browser",
    );
    const nonBrowserExecs = run.executions.filter(
      (exec) => exec.runner !== "vitest-browser",
    );
    return {
      id: run.id,
      pipelineNumber: run.pipelineNumber,
      workflow: run.workflow,
      testClass: run.testClass,
      trigger: run.trigger,
      status: run.status,
      durationMs: run.durationMs,
      startedAt: run.startedAt,
      lineCoveragePct: run.lineCoveragePct,
      totalCases: run.executions.length,
      browserGroup:
        browserExecs.length === 0
          ? null
          : {
              caseCount: browserExecs.length,
              status: aggregateExecutionStatus(browserExecs),
            },
      nonBrowserGroup:
        nonBrowserExecs.length === 0
          ? null
          : {
              caseCount: nonBrowserExecs.length,
              status: aggregateExecutionStatus(nonBrowserExecs),
            },
    };
  });
  return buildReadinessMatrixFromAggregates({
    runs: aggregateRuns,
    evalSuites: input.evalSuites,
  });
}
