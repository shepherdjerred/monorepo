import { z } from "zod";

export const RunnerKindSchema = z.enum([
  "vitest",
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

export type OverviewSummary = {
  readonly windowDays: WindowDays;
  readonly totalRuns: number;
  readonly passedRuns: number;
  readonly failedRuns: number;
  readonly flakyRuns: number;
  readonly runPassRate: number | null;
  readonly totalExecutions: number;
  readonly flakyTestCount: number;
  readonly avgRunDurationMs: number | null;
  readonly latestLineCoveragePct: number | null;
  readonly workspaces: readonly string[];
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

export type RunSummaryRow = {
  readonly id: string;
  readonly pipelineNumber: number;
  readonly workflow: string;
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
