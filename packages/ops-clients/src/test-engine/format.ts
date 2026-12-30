import { z } from "zod";

const RunSummarySchema = z.looseObject({
  id: z.string(),
  pipelineNumber: z.number().int(),
  workflow: z.string(),
  testClass: z.string(),
  trigger: z.string(),
  coverageScope: z.string().nullable(),
  commitSha: z.string(),
  branch: z.string(),
  event: z.string(),
  prNumber: z.number().int().nullable(),
  status: z.string(),
  durationMs: z.number().int().nonnegative(),
  startedAt: z.string(),
  ingestedAt: z.string(),
  s3Prefix: z.string().nullable(),
  totalCases: z.number().int().nonnegative(),
  passedCases: z.number().int().nonnegative(),
  failedCases: z.number().int().nonnegative(),
  flakyCases: z.number().int().nonnegative(),
  skippedCases: z.number().int().nonnegative(),
  lineCoveragePct: z.number().nullable(),
});
type RunSummary = z.infer<typeof RunSummarySchema>;

const RunExecutionSchema = z.looseObject({
  id: z.string(),
  testCaseId: z.string(),
  workspace: z.string(),
  suiteName: z.string(),
  caseName: z.string(),
  filePath: z.string().nullable(),
  runner: z.string(),
  status: z.string(),
  durationMs: z.number().int().nonnegative(),
  retries: z.number().int().nonnegative(),
  failureKind: z.string().nullable(),
  failureMessage: z.string().nullable(),
});

const RunCoverageSchema = z.looseObject({
  scope: z.string(),
  totalLines: z.number().int().nonnegative(),
  coveredLines: z.number().int().nonnegative(),
  linePct: z.number(),
  totalFunctions: z.number().int().nonnegative(),
  coveredFunctions: z.number().int().nonnegative(),
  functionPct: z.number(),
  totalBranches: z.number().int().nonnegative(),
  coveredBranches: z.number().int().nonnegative(),
  branchPct: z.number(),
  workspaces: z.array(z.looseObject({})),
});

const RunDetailSchema = z.looseObject({
  run: RunSummarySchema,
  coverage: RunCoverageSchema.nullable(),
  executions: z.array(RunExecutionSchema),
});
type RunDetail = z.infer<typeof RunDetailSchema>;

const FlakyTestSchema = z.looseObject({
  testCaseId: z.string(),
  workspace: z.string(),
  suiteName: z.string(),
  caseName: z.string(),
  filePath: z.string().nullable(),
  runner: z.string(),
  totalExecutions: z.number().int().nonnegative(),
  flakyExecutions: z.number().int().nonnegative(),
  failedExecutions: z.number().int().nonnegative(),
  flakeRate: z.number(),
  avgDurationMs: z.number().int().nonnegative(),
  lastSeenAt: z.string(),
  latestFailureKind: z.string().nullable(),
  latestFailureMessage: z.string().nullable(),
});
type FlakyTest = z.infer<typeof FlakyTestSchema>;

const SlowestTestSchema = z.looseObject({
  testCaseId: z.string(),
  workspace: z.string(),
  suiteName: z.string(),
  caseName: z.string(),
  filePath: z.string().nullable(),
  runner: z.string(),
  executions: z.number().int().nonnegative(),
  p50DurationMs: z.number().int().nonnegative(),
  p95DurationMs: z.number().int().nonnegative(),
  maxDurationMs: z.number().int().nonnegative(),
  avgDurationMs: z.number().int().nonnegative(),
  lastSeenAt: z.string(),
});
type SlowestTest = z.infer<typeof SlowestTestSchema>;

const CoverageScopeSummarySchema = z.looseObject({
  scope: z.string(),
  latestLinePct: z.number().nullable(),
  deltaLinePct: z.number().nullable(),
  workspaceCount: z.number().int().nonnegative(),
});

const OverviewSummarySchema = z.looseObject({
  windowDays: z.number().int(),
  totalRuns: z.number().int().nonnegative(),
  passedRuns: z.number().int().nonnegative(),
  failedRuns: z.number().int().nonnegative(),
  flakyRuns: z.number().int().nonnegative(),
  runPassRate: z.number().nullable(),
  mainTotalRuns: z.number().int().nonnegative(),
  mainPassedRuns: z.number().int().nonnegative(),
  mainPassRate: z.number().nullable(),
  nightlyWorkflowCount: z.number().int().nonnegative(),
  nightlyPassedCount: z.number().int().nonnegative(),
  nightlyWorkflows: z.array(z.string()),
  avgRunDurationMs: z.number().int().nonnegative().nullable(),
  latestLineCoveragePct: z.number().nullable(),
  coverageByScope: z.array(CoverageScopeSummarySchema),
  evalSuitesTotal: z.number().int().nonnegative(),
  evalSuitesPassing: z.number().int().nonnegative(),
  evalSuitesStale: z.number().int().nonnegative(),
  workspaces: z.array(z.string()),
});
type OverviewSummary = z.infer<typeof OverviewSummarySchema>;

function formatDuration(ms: number | null): string {
  if (ms === null) return "n/a";
  if (ms < 1000) return `${String(ms)}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const minutes = Math.floor(seconds / 60);
  const rem = Math.round(seconds % 60);
  return `${String(minutes)}m${String(rem)}s`;
}

function formatRate(pct: number | null): string {
  return pct === null ? "n/a" : `${pct.toFixed(1)}%`;
}

function formatRunList(runs: readonly RunSummary[]): string[] {
  if (runs.length === 0) return ["No test runs matched."];
  return runs.map((run) => {
    const cov =
      run.lineCoveragePct === null
        ? ""
        : ` cov=${formatRate(run.lineCoveragePct)}`;
    const pr = run.prNumber === null ? "" : ` pr=#${String(run.prNumber)}`;
    return `${run.id} [${run.status}] ${run.workflow} class=${run.testClass} trigger=${run.trigger} branch=${run.branch}${pr} sha=${run.commitSha.slice(0, 7)} cases=${String(run.passedCases)}/${String(run.totalCases)} fail=${String(run.failedCases)} flaky=${String(run.flakyCases)} dur=${formatDuration(run.durationMs)}${cov} started=${run.startedAt}`;
  });
}

function formatRunDetail(detail: RunDetail): string[] {
  const { run, coverage, executions } = detail;
  const lines = [
    `Run ${run.id} [${run.status}] ${run.workflow} (pipeline #${String(run.pipelineNumber)})`,
    `Class: ${run.testClass}  Trigger: ${run.trigger}  Branch: ${run.branch}  Commit: ${run.commitSha}`,
    `Started: ${run.startedAt}  Duration: ${formatDuration(run.durationMs)}`,
    `Cases: total=${String(run.totalCases)} passed=${String(run.passedCases)} failed=${String(run.failedCases)} flaky=${String(run.flakyCases)} skipped=${String(run.skippedCases)}`,
  ];
  if (coverage !== null) {
    lines.push(
      `Coverage (${coverage.scope}): lines=${formatRate(coverage.linePct)} (${String(coverage.coveredLines)}/${String(coverage.totalLines)}) functions=${formatRate(coverage.functionPct)} branches=${formatRate(coverage.branchPct)} workspaces=${String(coverage.workspaces.length)}`,
    );
  }
  const notable = executions.filter(
    (exec) => exec.status === "failed" || exec.status === "flaky",
  );
  lines.push(
    `Executions: ${String(executions.length)} recorded (${String(notable.length)} failed/flaky)`,
  );
  for (const exec of notable.slice(0, 20)) {
    const msg =
      exec.failureMessage === null
        ? ""
        : ` — ${exec.failureMessage.replaceAll(/\s+/gu, " ").slice(0, 120)}`;
    lines.push(
      `  [${exec.status}] ${exec.workspace} :: ${exec.suiteName} > ${exec.caseName} (${exec.runner}, ${formatDuration(exec.durationMs)}, retries=${String(exec.retries)})${msg}`,
    );
  }
  if (notable.length > 20) {
    lines.push(`  ... and ${String(notable.length - 20)} more failed/flaky`);
  }
  return lines;
}

function formatFlakyList(rows: readonly FlakyTest[]): string[] {
  if (rows.length === 0) return ["No flaky tests found in window."];
  return rows.map((row) => {
    const kind =
      row.latestFailureKind === null ? "" : ` kind=${row.latestFailureKind}`;
    return `${row.workspace} :: ${row.suiteName} > ${row.caseName} [${row.runner}] flakeRate=${formatRate(row.flakeRate)} (${String(row.flakyExecutions)}/${String(row.totalExecutions)}) failed=${String(row.failedExecutions)} avg=${formatDuration(row.avgDurationMs)}${kind} lastSeen=${row.lastSeenAt}`;
  });
}

function formatSlowestList(rows: readonly SlowestTest[]): string[] {
  if (rows.length === 0) return ["No slow tests found in window."];
  return rows.map(
    (row) =>
      `${row.workspace} :: ${row.suiteName} > ${row.caseName} [${row.runner}] p95=${formatDuration(row.p95DurationMs)} p50=${formatDuration(row.p50DurationMs)} max=${formatDuration(row.maxDurationMs)} avg=${formatDuration(row.avgDurationMs)} n=${String(row.executions)}`,
  );
}

function formatOverviewSummary(summary: OverviewSummary): string[] {
  const lines = [
    `Test Engine Summary (${String(summary.windowDays)}d window)`,
    `Runs: total=${String(summary.totalRuns)} passed=${String(summary.passedRuns)} failed=${String(summary.failedRuns)} flaky=${String(summary.flakyRuns)} passRate=${formatRate(summary.runPassRate)} avgDur=${formatDuration(summary.avgRunDurationMs)}`,
    `Main: passed=${String(summary.mainPassedRuns)}/${String(summary.mainTotalRuns)} (${formatRate(summary.mainPassRate)})  Nightly: ${String(summary.nightlyPassedCount)}/${String(summary.nightlyWorkflowCount)} workflows passing`,
    `Coverage: unitLine=${formatRate(summary.latestLineCoveragePct)}  Workspaces: ${String(summary.workspaces.length)}`,
    `Evals: passing=${String(summary.evalSuitesPassing)}/${String(summary.evalSuitesTotal)} stale=${String(summary.evalSuitesStale)}`,
  ];
  for (const scope of summary.coverageByScope) {
    const delta =
      scope.deltaLinePct === null
        ? ""
        : ` delta=${scope.deltaLinePct >= 0 ? "+" : ""}${scope.deltaLinePct.toFixed(1)}%`;
    lines.push(
      `  coverage[${scope.scope}]: ${formatRate(scope.latestLinePct)}${delta} (${String(scope.workspaceCount)} workspaces)`,
    );
  }
  return lines;
}

export const testEngineViews = {
  summary: { schema: OverviewSummarySchema, format: formatOverviewSummary },
  runs: { schema: z.array(RunSummarySchema), format: formatRunList },
  detail: { schema: RunDetailSchema, format: formatRunDetail },
  flaky: { schema: z.array(FlakyTestSchema), format: formatFlakyList },
  slow: { schema: z.array(SlowestTestSchema), format: formatSlowestList },
};
