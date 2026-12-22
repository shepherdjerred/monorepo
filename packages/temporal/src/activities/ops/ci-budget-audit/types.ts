export const CI_BUDGET_CATEGORIES = [
  "slow-verify-task",
  "hot-non-code-file",
  "sibling-lane-slower-than-verify",
  "truncated-ci-logs",
  "merge-train-regression",
] as const;

export type CiBudgetCategory = (typeof CI_BUDGET_CATEGORIES)[number];

export type CiBudgetThresholds = {
  readonly slowVerifyTaskP50Seconds: number;
  readonly slowVerifyTaskMinRuns: number;
  readonly hotNonCodeWeeklyCpuMinutes: number;
  readonly siblingLaneMaxExcessRatio: number;
  readonly siblingLaneMinRuns: number;
  readonly truncatedLogMaxLines: number;
  readonly mergeTrainMinMergedPrs: number;
  readonly mergeTrainMinThroughputPrsPerHour: number;
  readonly mergeTrainMaxWastedVerifyHoursPerPr: number;
};

export const DEFAULT_CI_BUDGET_THRESHOLDS: CiBudgetThresholds = {
  slowVerifyTaskP50Seconds: 180,
  slowVerifyTaskMinRuns: 3,
  hotNonCodeWeeklyCpuMinutes: 150,
  siblingLaneMaxExcessRatio: 0.2,
  siblingLaneMinRuns: 3,
  truncatedLogMaxLines: 4500,
  mergeTrainMinMergedPrs: 10,
  mergeTrainMinThroughputPrsPerHour: 4,
  mergeTrainMaxWastedVerifyHoursPerPr: 1,
};

export type VerifyTaskDiagnostic = {
  readonly taskId: string;
  readonly status: "HIT" | "MISS" | "BYPASS";
  readonly durationSeconds: number;
  readonly dependencies: readonly string[];
  /** Retained only for non-code/doc/test paths so memory stays bounded. */
  readonly trackedInputHashes: Readonly<Record<string, string>>;
};

export type VerifyRunDiagnostic = {
  readonly pipeline: number;
  readonly commit: string;
  readonly startedAtMs: number;
  /** Retained only for non-code/doc/test paths so memory stays bounded. */
  readonly globalTrackedInputHashes: Readonly<Record<string, string>>;
  readonly tasks: readonly VerifyTaskDiagnostic[];
};

export type HotNonCodeFileObservation = {
  readonly file: string;
  readonly invalidations: number;
  readonly affectedTasks: number;
  readonly cpuMinutesPerEdit: number;
  readonly weeklyCpuMinutes: number;
};

export type WorkflowLaneRunObservation = {
  readonly pipeline: number;
  readonly lane: string;
  readonly durationSeconds: number;
  readonly kind: "pr" | "merge-train";
};

export type StepLogObservation = {
  readonly pipeline: number;
  readonly pipelineUrl: string;
  readonly workflow: string;
  readonly stepName: string;
  readonly lineCount: number;
};

export type MergeTrainRunObservation = {
  readonly pipeline: number;
  readonly trainId: string;
  readonly attempt: number;
  readonly startedAtMs: number;
  readonly finishedAtMs: number;
  readonly verifyDurationSeconds: number;
  readonly merged: boolean;
};

export type MergeTrainWindowStats = {
  readonly mergedPrCount: number;
  readonly trainRuns: readonly MergeTrainRunObservation[];
};

export type CiBudgetAuditInput = {
  readonly windowStartIso: string;
  readonly windowEndIso: string;
  readonly windowDays: number;
  readonly verifyRuns: readonly VerifyRunDiagnostic[];
  /** Optional precomputed hot non-code file invalidations; derived from verifyRuns when omitted. */
  readonly hotNonCodeFiles?: readonly HotNonCodeFileObservation[];
  readonly laneRuns: readonly WorkflowLaneRunObservation[];
  readonly stepLogs: readonly StepLogObservation[];
  readonly mergeTrain: MergeTrainWindowStats;
};

export type SlowVerifyTaskOffender = {
  readonly taskId: string;
  readonly runs: number;
  readonly p50Seconds: number;
  readonly p90Seconds: number;
  readonly maxSeconds: number;
  readonly totalCpuMinutes: number;
};

export type HotNonCodeFileOffender = HotNonCodeFileObservation;

export type SiblingLaneOffender = {
  readonly lane: string;
  readonly runs: number;
  readonly p50Seconds: number;
  readonly p90Seconds: number;
  readonly verifyP50Seconds: number;
  readonly excessRatio: number;
};

export type TruncatedLogOffender = {
  readonly workflow: string;
  readonly stepName: string;
  readonly maxLineCount: number;
  readonly breachingRuns: number;
  readonly worstPipeline: number;
  readonly worstPipelineUrl: string;
};

export type MergeTrainRegressionSummary = {
  readonly mergedPrCount: number;
  readonly totalTrainRuns: number;
  readonly nonMergedTrainRuns: number;
  readonly activeWindowHours: number;
  readonly throughputPrsPerHour: number | null;
  readonly nonMergedVerifyHours: number;
  readonly wastedVerifyHoursPerPr: number;
  readonly throughputBreached: boolean;
  readonly wasteBreached: boolean;
};

export type CiBudgetTriageUrgency = "high" | "medium" | "low";
export type CiBudgetTriageImpact = "high" | "medium" | "low";
export type CiBudgetTriageEffort = "xs" | "s" | "m" | "l" | "xl";

export type CiBudgetBreach = {
  readonly category: CiBudgetCategory;
  readonly dedupeKey: string;
  readonly title: string;
  readonly summary: string;
  readonly urgency: CiBudgetTriageUrgency;
  readonly impact: CiBudgetTriageImpact;
  readonly effort: CiBudgetTriageEffort;
  readonly evidenceTableMarkdown: string;
  readonly issueBodyMarkdown: string;
  readonly weeklyCommentMarkdown: string;
};

export type CiBudgetSummaryMetrics = {
  readonly verifyRunsAnalyzed: number;
  readonly verifyP50Seconds: number | null;
  readonly laneSamplesAnalyzed: number;
  readonly stepLogsInspected: number;
  readonly mergedPrCount: number;
  readonly mergeTrainActiveHours: number;
  readonly mergeTrainThroughputPrsPerHour: number | null;
  readonly mergeTrainWastedVerifyHoursPerPr: number | null;
};

export type CiBudgetEvaluation = {
  readonly isoWeek: string;
  readonly windowStartIso: string;
  readonly windowEndIso: string;
  readonly windowDays: number;
  readonly summary: CiBudgetSummaryMetrics;
  readonly slowVerifyTasks: readonly SlowVerifyTaskOffender[];
  readonly hotNonCodeFiles: readonly HotNonCodeFileOffender[];
  readonly slowSiblingLanes: readonly SiblingLaneOffender[];
  readonly truncatedLogs: readonly TruncatedLogOffender[];
  readonly mergeTrainRegression: MergeTrainRegressionSummary | null;
  readonly breaches: readonly CiBudgetBreach[];
  readonly reportMarkdown: string;
};

export type CiBudgetTrackerAction = {
  readonly category: CiBudgetCategory;
  readonly dedupeKey: string;
  readonly action:
    | "created"
    | "upvoted-and-commented"
    | "upvoted-already-commented-this-week"
    | "paused";
  readonly issue?: string;
  readonly detail?: string;
};

export type CiBudgetAuditResult = {
  readonly isoWeek: string;
  readonly windowStartIso: string;
  readonly windowEndIso: string;
  readonly breachCount: number;
  readonly trackerWritesPaused: boolean;
  readonly degradedSources: readonly string[];
  readonly actions: readonly CiBudgetTrackerAction[];
  readonly summary: CiBudgetSummaryMetrics;
};
