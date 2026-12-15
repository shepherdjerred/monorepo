import { z } from "zod";

export const RunnerKindSchema = z.enum([
  "vitest",
  "vitest-browser",
  "playwright",
  "go",
  "cargo",
  "dotnet",
  "pytest",
  "swift",
  "junit",
  "other",
]);
export type RunnerKind = z.infer<typeof RunnerKindSchema>;

export const TestClassSchema = z.enum([
  "unit",
  "integration",
  "browser",
  "e2e",
  "smoke",
  "design-audit",
]);
export type TestClass = z.infer<typeof TestClassSchema>;

export const TriggerKindSchema = z.enum(["pr", "main", "nightly", "local"]);
export type TriggerKind = z.infer<typeof TriggerKindSchema>;

export const CoverageScopeSchema = z.enum(["unit", "extended", "browser"]);
export type CoverageScope = z.infer<typeof CoverageScopeSchema>;

export const EvalCadenceSchema = z.enum(["scheduled", "manual"]);
export type EvalCadence = z.infer<typeof EvalCadenceSchema>;

export const EvalStatusSchema = z.enum(["passed", "failed"]);
export type EvalStatus = z.infer<typeof EvalStatusSchema>;

export const EvalComparatorSchema = z.enum(["gte", "lte", "eq"]);
export type EvalComparator = z.infer<typeof EvalComparatorSchema>;

export const EvalCaseStatusSchema = z.enum(["passed", "failed", "skipped"]);
export type EvalCaseStatus = z.infer<typeof EvalCaseStatusSchema>;

export const ExecutionStatusSchema = z.enum([
  "passed",
  "failed",
  "skipped",
  "flaky",
]);
export type ExecutionStatus = z.infer<typeof ExecutionStatusSchema>;

export const RunStatusSchema = z.enum([
  "passed",
  "failed",
  "flaky",
  "cancelled",
  "running",
]);
export type RunStatus = z.infer<typeof RunStatusSchema>;

export const CoverageFormatSchema = z.enum(["lcov", "go", "cobertura"]);
export type CoverageFormat = z.infer<typeof CoverageFormatSchema>;

export const WindowDaysSchema = z.union([
  z.literal(7),
  z.literal(14),
  z.literal(30),
]);
export type WindowDays = z.infer<typeof WindowDaysSchema>;

export const IngestTestCaseSchema = z.object({
  workspace: z.string().min(1),
  suiteName: z.string().min(1),
  caseName: z.string().min(1),
  filePath: z.string().min(1).optional(),
  runner: RunnerKindSchema,
  status: ExecutionStatusSchema,
  durationMs: z.number().int().nonnegative(),
  retries: z.number().int().nonnegative().default(0),
  failureKind: z.string().min(1).optional(),
  failureMessage: z.string().optional(),
});
export type IngestTestCase = z.infer<typeof IngestTestCaseSchema>;

export const IngestCoverageSchema = z.object({
  workspace: z.string().min(1),
  format: CoverageFormatSchema,
  linesTotal: z.number().int().nonnegative(),
  linesCovered: z.number().int().nonnegative(),
  functionsTotal: z.number().int().nonnegative(),
  functionsCovered: z.number().int().nonnegative(),
  branchesTotal: z.number().int().nonnegative(),
  branchesCovered: z.number().int().nonnegative(),
  s3Key: z.string().min(1).optional(),
});
export type IngestCoverage = z.infer<typeof IngestCoverageSchema>;

export const IngestRunPayloadSchema = z.object({
  pipelineNumber: z.number().int().positive(),
  workflow: z.string().min(1),
  testClass: TestClassSchema.optional(),
  trigger: TriggerKindSchema.optional(),
  coverageScope: CoverageScopeSchema.optional(),
  commitSha: z.string().min(1),
  branch: z.string().min(1),
  event: z.string().min(1),
  prNumber: z.number().int().positive().nullable().optional(),
  status: RunStatusSchema,
  durationMs: z.number().int().nonnegative(),
  startedAt: z.iso.datetime({ offset: true }),
  s3Prefix: z.string().min(1).nullable().optional(),
  testCases: z.array(IngestTestCaseSchema),
  coverage: z.array(IngestCoverageSchema).optional(),
});
export type IngestRunPayload = z.infer<typeof IngestRunPayloadSchema>;

export const IngestEvalMetricSchema = z.object({
  name: z.string().min(1),
  value: z.number(),
  unit: z.string().min(1).optional(),
  threshold: z.number().optional(),
  comparator: EvalComparatorSchema.optional(),
  passed: z.boolean(),
});
export type IngestEvalMetric = z.infer<typeof IngestEvalMetricSchema>;

export const IngestEvalCaseSchema = z.object({
  caseName: z.string().min(1),
  status: EvalCaseStatusSchema,
  score: z.number().optional(),
  durationMs: z.number().int().nonnegative(),
  detail: z.string().optional(),
});
export type IngestEvalCase = z.infer<typeof IngestEvalCaseSchema>;

export const IngestEvalPayloadSchema = z.object({
  suite: z.string().min(1),
  workspace: z.string().min(1),
  cadence: EvalCadenceSchema,
  target: z.string().min(1).optional(),
  commitSha: z.string().min(1),
  branch: z.string().min(1),
  status: EvalStatusSchema,
  primaryMetricName: z.string().min(1),
  primaryMetricValue: z.number(),
  primaryMetricUnit: z.string().min(1).optional(),
  primaryThreshold: z.number().optional(),
  durationMs: z.number().int().nonnegative(),
  startedAt: z.iso.datetime({ offset: true }),
  s3Prefix: z.string().min(1).nullable().optional(),
  metrics: z.array(IngestEvalMetricSchema).default([]),
  cases: z.array(IngestEvalCaseSchema).default([]),
});
export type IngestEvalPayload = z.infer<typeof IngestEvalPayloadSchema>;

export type CoverageSummary = {
  readonly linesTotal: number;
  readonly linesCovered: number;
  readonly functionsTotal: number;
  readonly functionsCovered: number;
  readonly branchesTotal: number;
  readonly branchesCovered: number;
};

export type IngestRunResult = {
  readonly runId: string;
  readonly created: boolean;
  readonly testCasesIngested: number;
  readonly coverageWorkspacesIngested: number;
};

export type IngestEvalResult = {
  readonly evalRunId: string;
  readonly metricsIngested: number;
  readonly casesIngested: number;
};

export type CoverageScopeSummary = {
  readonly scope: CoverageScope;
  readonly latestLinePct: number | null;
  readonly deltaLinePct: number | null;
  readonly workspaceCount: number;
  readonly latestRunId: string | null;
  readonly latestStartedAt: string | null;
};

export type OverviewSummary = {
  readonly windowDays: WindowDays;
  readonly totalRuns: number;
  readonly passedRuns: number;
  readonly failedRuns: number;
  readonly flakyRuns: number;
  readonly runPassRate: number | null;
  readonly mainTotalRuns: number;
  readonly mainPassedRuns: number;
  readonly mainPassRate: number | null;
  readonly nightlyWorkflowCount: number;
  readonly nightlyPassedCount: number;
  readonly nightlyWorkflows: readonly string[];
  readonly totalExecutions: number;
  readonly flakyTestCount: number;
  readonly avgRunDurationMs: number | null;
  readonly latestLineCoveragePct: number | null;
  readonly coverageByScope: readonly CoverageScopeSummary[];
  readonly evalSuitesTotal: number;
  readonly evalSuitesPassing: number;
  readonly evalSuitesStale: number;
  readonly workspaces: readonly string[];
};

export type ReadinessMatrixClass = TestClass | "evals";

export type ReadinessMatrixCell = {
  readonly testClass: ReadinessMatrixClass;
  readonly trigger: TriggerKind;
  readonly status: "passed" | "failed" | "flaky" | "scheduled" | "unscheduled";
  readonly passRate: number | null;
  readonly runCount: number;
  readonly passedCount: number;
  readonly failedCount: number;
  readonly flakyCount: number;
  readonly latestRunId: string | null;
  readonly latestPipelineNumber: number | null;
  readonly latestWorkflow: string | null;
  readonly latestStartedAt: string | null;
  readonly latestCaseCount: number;
  readonly latestDurationMs: number | null;
  readonly latestLineCoveragePct: number | null;
  readonly workflows: readonly string[];
};

export type ReadinessMatrixRow = {
  readonly testClass: ReadinessMatrixClass;
  readonly cells: Readonly<Record<TriggerKind, ReadinessMatrixCell>>;
};

export type WorkspaceClassRunSummary = {
  readonly testClass: TestClass;
  readonly status: "passed" | "failed" | "flaky";
  readonly workflow: string;
  readonly trigger: TriggerKind;
  readonly runId: string;
  readonly caseCount: number;
  readonly startedAt: string;
};

export type WorkspaceEvalSummary = {
  readonly suite: string;
  readonly cadence: EvalCadence;
  readonly status: EvalStatus;
  readonly primaryMetricName: string;
  readonly primaryMetricValue: number;
  readonly primaryMetricUnit: string | null;
  readonly primaryThreshold: number | null;
  readonly startedAt: string;
  readonly stale: boolean;
};

export type WorkspaceHealthRow = {
  readonly workspace: string;
  readonly classes: readonly WorkspaceClassRunSummary[];
  readonly evals: readonly WorkspaceEvalSummary[];
  readonly unitCoveragePct: number | null;
  readonly browserCoveragePct: number | null;
  readonly extendedCoveragePct: number | null;
  readonly flakyCount: number;
  readonly p95DurationMs: number;
  readonly totalExecutions: number;
};

export type FlakyTestRow = {
  readonly testCaseId: string;
  readonly workspace: string;
  readonly suiteName: string;
  readonly caseName: string;
  readonly filePath: string | null;
  readonly runner: string;
  readonly totalExecutions: number;
  readonly flakyExecutions: number;
  readonly failedExecutions: number;
  readonly flakeRate: number;
  readonly avgDurationMs: number;
  readonly lastSeenAt: string;
  readonly latestFailureKind: string | null;
  readonly latestFailureMessage: string | null;
};

export type SlowestTestRow = {
  readonly testCaseId: string;
  readonly workspace: string;
  readonly suiteName: string;
  readonly caseName: string;
  readonly filePath: string | null;
  readonly runner: string;
  readonly executions: number;
  readonly p50DurationMs: number;
  readonly p95DurationMs: number;
  readonly maxDurationMs: number;
  readonly avgDurationMs: number;
  readonly lastSeenAt: string;
};

export type CoverageTrendPoint = {
  readonly runId: string;
  readonly scope: CoverageScope;
  readonly pipelineNumber: number;
  readonly workflow: string;
  readonly branch: string;
  readonly commitSha: string;
  readonly startedAt: string;
  readonly linesTotal: number;
  readonly linesCovered: number;
  readonly linePct: number;
  readonly functionsTotal: number;
  readonly functionsCovered: number;
  readonly functionPct: number;
  readonly branchesTotal: number;
  readonly branchesCovered: number;
  readonly branchPct: number;
};

export type WorkspaceCoverageRow = {
  readonly workspace: string;
  readonly scope: CoverageScope;
  readonly format: string;
  readonly linesTotal: number;
  readonly linesCovered: number;
  readonly linePct: number;
  readonly functionsTotal: number;
  readonly functionsCovered: number;
  readonly functionPct: number;
  readonly branchesTotal: number;
  readonly branchesCovered: number;
  readonly branchPct: number;
  readonly s3Key: string | null;
  readonly runId: string;
  readonly startedAt: string;
};

export type WorkspaceCoverageComparisonRow = {
  readonly workspace: string;
  readonly format: string;
  readonly unitLinePct: number | null;
  readonly browserLinePct: number | null;
  readonly extendedLinePct: number | null;
  readonly unitStartedAt: string | null;
  readonly browserStartedAt: string | null;
  readonly extendedStartedAt: string | null;
};

export type RunSummaryRow = {
  readonly id: string;
  readonly pipelineNumber: number;
  readonly workflow: string;
  readonly testClass: TestClass;
  readonly trigger: TriggerKind;
  readonly coverageScope: CoverageScope | null;
  readonly commitSha: string;
  readonly branch: string;
  readonly event: string;
  readonly prNumber: number | null;
  readonly status: string;
  readonly durationMs: number;
  readonly startedAt: string;
  readonly ingestedAt: string;
  readonly s3Prefix: string | null;
  readonly totalCases: number;
  readonly passedCases: number;
  readonly failedCases: number;
  readonly flakyCases: number;
  readonly skippedCases: number;
  readonly lineCoveragePct: number | null;
};

export type RunExecutionRow = {
  readonly id: string;
  readonly testCaseId: string;
  readonly workspace: string;
  readonly suiteName: string;
  readonly caseName: string;
  readonly filePath: string | null;
  readonly runner: string;
  readonly status: string;
  readonly durationMs: number;
  readonly retries: number;
  readonly failureKind: string | null;
  readonly failureMessage: string | null;
};

export type RunDetail = {
  readonly run: RunSummaryRow;
  readonly coverage: {
    readonly scope: CoverageScope;
    readonly totalLines: number;
    readonly coveredLines: number;
    readonly linePct: number;
    readonly totalFunctions: number;
    readonly coveredFunctions: number;
    readonly functionPct: number;
    readonly totalBranches: number;
    readonly coveredBranches: number;
    readonly branchPct: number;
    readonly workspaces: readonly WorkspaceCoverageRow[];
  } | null;
  readonly executions: readonly RunExecutionRow[];
};

export type EvalMetricRow = {
  readonly id: string;
  readonly name: string;
  readonly value: number;
  readonly unit: string | null;
  readonly threshold: number | null;
  readonly comparator: EvalComparator | null;
  readonly passed: boolean;
};

export type EvalCaseRow = {
  readonly id: string;
  readonly caseName: string;
  readonly status: EvalCaseStatus;
  readonly score: number | null;
  readonly durationMs: number;
  readonly detail: string | null;
};

export type EvalRunSummary = {
  readonly id: string;
  readonly suite: string;
  readonly workspace: string;
  readonly cadence: EvalCadence;
  readonly target: string | null;
  readonly commitSha: string;
  readonly branch: string;
  readonly status: EvalStatus;
  readonly primaryMetricName: string;
  readonly primaryMetricValue: number;
  readonly primaryMetricUnit: string | null;
  readonly primaryThreshold: number | null;
  readonly durationMs: number;
  readonly startedAt: string;
  readonly s3Prefix: string | null;
  readonly ingestedAt: string;
  readonly caseCount: number;
  readonly passedCases: number;
  readonly failedCases: number;
};

export type EvalSuiteTrendPoint = {
  readonly runId: string;
  readonly startedAt: string;
  readonly value: number;
  readonly status: EvalStatus;
};

export type EvalSuiteSummary = {
  readonly suite: string;
  readonly workspace: string;
  readonly cadence: EvalCadence;
  readonly target: string | null;
  readonly latestRunId: string;
  readonly latestStatus: EvalStatus;
  readonly primaryMetricName: string;
  readonly primaryMetricValue: number;
  readonly primaryMetricUnit: string | null;
  readonly primaryThreshold: number | null;
  readonly latestStartedAt: string;
  readonly runCount: number;
  readonly stale: boolean;
  readonly trend: readonly EvalSuiteTrendPoint[];
};

export type EvalRunDetail = {
  readonly run: EvalRunSummary;
  readonly metrics: readonly EvalMetricRow[];
  readonly cases: readonly EvalCaseRow[];
};
