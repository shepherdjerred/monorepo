import type {
  CoverageTrendPoint,
  FlakyTestRow,
  IngestRunPayload,
  IngestRunResult,
  OverviewSummary,
  RunDetail,
  RunSummaryRow,
  SlowestTestRow,
  WindowDays,
  WorkspaceCoverageRow,
} from "./shared/ingest-schema.ts";

export type ListTestsParams = {
  readonly windowDays: WindowDays;
  readonly workspace?: string | undefined;
  readonly runner?: string | undefined;
  readonly limit?: number | undefined;
};

export type ListRunsParams = {
  readonly workflow?: string | undefined;
  readonly branch?: string | undefined;
  readonly status?: string | undefined;
  readonly limit?: number | undefined;
};

export type TestEngineRepository = {
  ingestRun: (payload: IngestRunPayload) => Promise<IngestRunResult>;
  getOverviewSummary: (windowDays: WindowDays) => Promise<OverviewSummary>;
  listFlakyTests: (params: ListTestsParams) => Promise<FlakyTestRow[]>;
  listSlowestTests: (params: ListTestsParams) => Promise<SlowestTestRow[]>;
  getCoverageTrends: (windowDays: WindowDays) => Promise<CoverageTrendPoint[]>;
  getCoverageByWorkspace: (
    windowDays: WindowDays,
  ) => Promise<WorkspaceCoverageRow[]>;
  listRuns: (params: ListRunsParams) => Promise<RunSummaryRow[]>;
  getRunDetail: (id: string) => Promise<RunDetail | null>;
};

export const DEFAULT_LIMIT = 50;
const MS_PER_DAY = 86_400_000;

export function percent(covered: number, total: number): number {
  return total <= 0 ? 0 : Math.round((covered / total) * 1000) / 10;
}

export function percentile(
  sortedAscending: readonly number[],
  p: number,
): number {
  if (sortedAscending.length === 0) {
    return 0;
  }
  const index = Math.min(
    sortedAscending.length - 1,
    Math.max(0, Math.ceil((p / 100) * sortedAscending.length) - 1),
  );
  return sortedAscending[index] ?? 0;
}

export function isFlakyExecution(status: string, retries: number): boolean {
  return status === "flaky" || (status === "passed" && retries > 0);
}

export function windowCutoff(windowDays: WindowDays, now: Date): Date {
  return new Date(now.getTime() - windowDays * MS_PER_DAY);
}

export type ExecutionWithCase = {
  readonly id: string;
  readonly runId: string;
  readonly testCaseId: string;
  readonly status: string;
  readonly durationMs: number;
  readonly retries: number;
  readonly failureKind: string | null;
  readonly failureMessage: string | null;
  readonly createdAt: Date;
  readonly testCase: {
    readonly id: string;
    readonly workspace: string;
    readonly suiteName: string;
    readonly caseName: string;
    readonly filePath: string | null;
    readonly runner: string;
    readonly lastSeenAt: Date;
  };
};

export function summarizeRunStatusCounts(
  runs: readonly { readonly status: string; readonly durationMs: number }[],
): {
  readonly passedRuns: number;
  readonly failedRuns: number;
  readonly flakyRuns: number;
  readonly durationSum: number;
} {
  let passedRuns = 0;
  let failedRuns = 0;
  let flakyRuns = 0;
  let durationSum = 0;
  for (const run of runs) {
    durationSum += run.durationMs;
    switch (run.status) {
      case "passed":
        passedRuns += 1;
        break;
      case "failed":
        failedRuns += 1;
        break;
      case "flaky":
        flakyRuns += 1;
        break;
      default:
        break;
    }
  }
  return { passedRuns, failedRuns, flakyRuns, durationSum };
}

export function computeFlakyRows(
  executions: readonly ExecutionWithCase[],
  limit: number,
): FlakyTestRow[] {
  const byCase = new Map<
    string,
    {
      testCase: ExecutionWithCase["testCase"];
      total: number;
      flaky: number;
      failed: number;
      durationSum: number;
      latestFailureAt: number;
      latestFailureKind: string | null;
      latestFailureMessage: string | null;
    }
  >();

  for (const exec of executions) {
    let entry = byCase.get(exec.testCaseId);
    if (entry === undefined) {
      entry = {
        testCase: exec.testCase,
        total: 0,
        flaky: 0,
        failed: 0,
        durationSum: 0,
        latestFailureAt: -1,
        latestFailureKind: null,
        latestFailureMessage: null,
      };
      byCase.set(exec.testCaseId, entry);
    }
    entry.total += 1;
    entry.durationSum += exec.durationMs;
    if (isFlakyExecution(exec.status, exec.retries)) {
      entry.flaky += 1;
    }
    if (exec.status === "failed") {
      entry.failed += 1;
    }
    const ts = exec.createdAt.getTime();
    if (
      (exec.failureMessage !== null || exec.failureKind !== null) &&
      ts >= entry.latestFailureAt
    ) {
      entry.latestFailureAt = ts;
      entry.latestFailureKind = exec.failureKind;
      entry.latestFailureMessage = exec.failureMessage;
    }
  }

  const rows: FlakyTestRow[] = [];
  for (const entry of byCase.values()) {
    if (entry.flaky === 0) {
      continue;
    }
    rows.push({
      testCaseId: entry.testCase.id,
      workspace: entry.testCase.workspace,
      suiteName: entry.testCase.suiteName,
      caseName: entry.testCase.caseName,
      filePath: entry.testCase.filePath,
      runner: entry.testCase.runner,
      totalExecutions: entry.total,
      flakyExecutions: entry.flaky,
      failedExecutions: entry.failed,
      flakeRate: percent(entry.flaky, entry.total),
      avgDurationMs: Math.round(entry.durationSum / entry.total),
      lastSeenAt: entry.testCase.lastSeenAt.toISOString(),
      latestFailureKind: entry.latestFailureKind,
      latestFailureMessage: entry.latestFailureMessage,
    });
  }

  rows.sort((a, b) => {
    if (b.flakeRate !== a.flakeRate) return b.flakeRate - a.flakeRate;
    if (b.flakyExecutions !== a.flakyExecutions) {
      return b.flakyExecutions - a.flakyExecutions;
    }
    return b.totalExecutions - a.totalExecutions;
  });

  return rows.slice(0, limit);
}

export function computeSlowestRows(
  executions: readonly ExecutionWithCase[],
  limit: number,
): SlowestTestRow[] {
  const byCase = new Map<
    string,
    {
      testCase: ExecutionWithCase["testCase"];
      durations: number[];
    }
  >();

  for (const exec of executions) {
    if (exec.status === "skipped") {
      continue;
    }
    let entry = byCase.get(exec.testCaseId);
    if (entry === undefined) {
      entry = { testCase: exec.testCase, durations: [] };
      byCase.set(exec.testCaseId, entry);
    }
    entry.durations.push(exec.durationMs);
  }

  const rows: SlowestTestRow[] = [];
  for (const entry of byCase.values()) {
    if (entry.durations.length === 0) {
      continue;
    }
    const sorted = [...entry.durations].sort((a, b) => a - b);
    const sum = sorted.reduce((acc, value) => acc + value, 0);
    rows.push({
      testCaseId: entry.testCase.id,
      workspace: entry.testCase.workspace,
      suiteName: entry.testCase.suiteName,
      caseName: entry.testCase.caseName,
      filePath: entry.testCase.filePath,
      runner: entry.testCase.runner,
      executions: sorted.length,
      p50DurationMs: percentile(sorted, 50),
      p95DurationMs: percentile(sorted, 95),
      maxDurationMs: sorted.at(-1) ?? 0,
      avgDurationMs: Math.round(sum / sorted.length),
      lastSeenAt: entry.testCase.lastSeenAt.toISOString(),
    });
  }

  rows.sort((a, b) => {
    return b.p95DurationMs === a.p95DurationMs
      ? b.avgDurationMs - a.avgDurationMs
      : b.p95DurationMs - a.p95DurationMs;
  });

  return rows.slice(0, limit);
}

export function buildOverviewSummary(input: {
  readonly windowDays: WindowDays;
  readonly runs: readonly {
    readonly status: string;
    readonly durationMs: number;
  }[];
  readonly executions: readonly {
    readonly testCaseId: string;
    readonly status: string;
    readonly retries: number;
  }[];
  readonly latestCoverage: {
    readonly totalLines: number;
    readonly coveredLines: number;
  } | null;
  readonly workspaces: readonly string[];
}): OverviewSummary {
  const totalRuns = input.runs.length;
  const { passedRuns, failedRuns, flakyRuns, durationSum } =
    summarizeRunStatusCounts(input.runs);

  const flakyCaseIds = new Set<string>();
  for (const exec of input.executions) {
    if (isFlakyExecution(exec.status, exec.retries)) {
      flakyCaseIds.add(exec.testCaseId);
    }
  }

  return {
    windowDays: input.windowDays,
    totalRuns,
    passedRuns,
    failedRuns,
    flakyRuns,
    runPassRate: totalRuns === 0 ? null : percent(passedRuns, totalRuns),
    totalExecutions: input.executions.length,
    flakyTestCount: flakyCaseIds.size,
    avgRunDurationMs:
      totalRuns === 0 ? null : Math.round(durationSum / totalRuns),
    latestLineCoveragePct:
      input.latestCoverage === null
        ? null
        : percent(
            input.latestCoverage.coveredLines,
            input.latestCoverage.totalLines,
          ),
    workspaces: input.workspaces,
  };
}

export function summarizeRunRow(input: {
  readonly id: string;
  readonly pipelineNumber: number;
  readonly workflow: string;
  readonly commitSha: string;
  readonly branch: string;
  readonly event: string;
  readonly prNumber: number | null;
  readonly status: string;
  readonly durationMs: number;
  readonly startedAt: Date;
  readonly ingestedAt: Date;
  readonly s3Prefix: string | null;
  readonly executions: readonly {
    readonly status: string;
    readonly retries: number;
  }[];
  readonly coverageRun: {
    readonly totalLines: number;
    readonly coveredLines: number;
  } | null;
}): RunSummaryRow {
  let passedCases = 0;
  let failedCases = 0;
  let flakyCases = 0;
  let skippedCases = 0;
  for (const exec of input.executions) {
    if (isFlakyExecution(exec.status, exec.retries)) {
      flakyCases += 1;
      continue;
    }
    switch (exec.status) {
      case "passed":
        passedCases += 1;
        break;
      case "failed":
        failedCases += 1;
        break;
      case "skipped":
        skippedCases += 1;
        break;
      default:
        break;
    }
  }
  return {
    id: input.id,
    pipelineNumber: input.pipelineNumber,
    workflow: input.workflow,
    commitSha: input.commitSha,
    branch: input.branch,
    event: input.event,
    prNumber: input.prNumber,
    status: input.status,
    durationMs: input.durationMs,
    startedAt: input.startedAt.toISOString(),
    ingestedAt: input.ingestedAt.toISOString(),
    s3Prefix: input.s3Prefix,
    totalCases: input.executions.length,
    passedCases,
    failedCases,
    flakyCases,
    skippedCases,
    lineCoveragePct:
      input.coverageRun === null
        ? null
        : percent(input.coverageRun.coveredLines, input.coverageRun.totalLines),
  };
}
