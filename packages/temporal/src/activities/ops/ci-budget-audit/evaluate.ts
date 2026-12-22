import {
  formatHotNonCodeFileBreach,
  formatMergeTrainRegressionBreach,
  formatSiblingLaneBreach,
  formatSlowVerifyTaskBreach,
  formatTruncatedLogBreach,
  formatWeeklyBudgetReport,
} from "./format.ts";
import {
  collectMissDurationsByTask,
  deriveHotNonCodeFiles,
  isNonCodeDocOrTestFile,
  median,
  mergeTimeIntervalsMs,
  nearestRankPercentile,
} from "./hot-files.ts";
import {
  DEFAULT_CI_BUDGET_THRESHOLDS,
  type CiBudgetAuditInput,
  type CiBudgetBreach,
  type CiBudgetEvaluation,
  type CiBudgetThresholds,
  type HotNonCodeFileOffender,
  type MergeTrainRegressionSummary,
  type MergeTrainWindowStats,
  type SiblingLaneOffender,
  type SlowVerifyTaskOffender,
  type StepLogObservation,
  type TruncatedLogOffender,
  type VerifyRunDiagnostic,
  type WorkflowLaneRunObservation,
} from "./types.ts";

const FLOAT_EPSILON = 1e-9;
const NON_SIBLING_LANES: ReadonlySet<string> = new Set([
  "verify",
  "ci-complete",
]);

/** Deterministic UTC ISO 8601 week key (`YYYY-Www`) from an ISO timestamp. */
export function isoWeekKey(isoTimestamp: string): string {
  const parsedMs = Date.parse(isoTimestamp);
  if (!Number.isFinite(parsedMs)) {
    throw new TypeError(
      `Invalid ISO timestamp for CI budget audit: ${isoTimestamp}`,
    );
  }
  const source = new Date(parsedMs);
  const utc = new Date(
    Date.UTC(
      source.getUTCFullYear(),
      source.getUTCMonth(),
      source.getUTCDate(),
    ),
  );
  const dayOfWeek = utc.getUTCDay() === 0 ? 7 : utc.getUTCDay();
  utc.setUTCDate(utc.getUTCDate() + 4 - dayOfWeek);
  const isoYear = utc.getUTCFullYear();
  const yearStartMs = Date.UTC(isoYear, 0, 1);
  const weekNumber = Math.ceil(
    ((utc.getTime() - yearStartMs) / 86_400_000 + 1) / 7,
  );
  return `${String(isoYear)}-W${String(weekNumber).padStart(2, "0")}`;
}

export function evaluateSlowVerifyTasks(
  runs: readonly VerifyRunDiagnostic[],
  thresholds: CiBudgetThresholds = DEFAULT_CI_BUDGET_THRESHOLDS,
): SlowVerifyTaskOffender[] {
  const byTask = collectMissDurationsByTask(runs);
  const offenders: SlowVerifyTaskOffender[] = [];
  for (const [taskId, durations] of byTask) {
    if (durations.length < thresholds.slowVerifyTaskMinRuns) continue;
    const p50Seconds = median(durations);
    const p90Seconds = nearestRankPercentile(durations, 0.9);
    if (
      p50Seconds === null ||
      p90Seconds === null ||
      p50Seconds <= thresholds.slowVerifyTaskP50Seconds + FLOAT_EPSILON
    ) {
      continue;
    }
    const totalSeconds = durations.reduce((sum, value) => sum + value, 0);
    offenders.push({
      taskId,
      runs: durations.length,
      p50Seconds,
      p90Seconds,
      maxSeconds: Math.max(...durations),
      totalCpuMinutes: totalSeconds / 60,
    });
  }
  return offenders.toSorted(
    (left, right) =>
      right.p50Seconds - left.p50Seconds ||
      right.totalCpuMinutes - left.totalCpuMinutes ||
      left.taskId.localeCompare(right.taskId),
  );
}

export function evaluateHotNonCodeFiles(
  input: Pick<
    CiBudgetAuditInput,
    "verifyRuns" | "hotNonCodeFiles" | "windowDays"
  >,
  thresholds: CiBudgetThresholds = DEFAULT_CI_BUDGET_THRESHOLDS,
): HotNonCodeFileOffender[] {
  const candidates =
    input.hotNonCodeFiles ??
    deriveHotNonCodeFiles(input.verifyRuns, input.windowDays);
  return candidates
    .filter(
      (entry) =>
        isNonCodeDocOrTestFile(entry.file) &&
        entry.weeklyCpuMinutes >
          thresholds.hotNonCodeWeeklyCpuMinutes + FLOAT_EPSILON,
    )
    .toSorted(
      (left, right) =>
        right.weeklyCpuMinutes - left.weeklyCpuMinutes ||
        left.file.localeCompare(right.file),
    );
}

export function evaluateSiblingLanes(
  laneRuns: readonly WorkflowLaneRunObservation[],
  thresholds: CiBudgetThresholds = DEFAULT_CI_BUDGET_THRESHOLDS,
): {
  readonly verifyP50Seconds: number | null;
  readonly offenders: SiblingLaneOffender[];
} {
  const byLane = new Map<string, number[]>();
  for (const run of laneRuns) {
    if (!Number.isFinite(run.durationSeconds) || run.durationSeconds <= 0) {
      continue;
    }
    const list = byLane.get(run.lane) ?? [];
    list.push(run.durationSeconds);
    byLane.set(run.lane, list);
  }
  const verifyP50Seconds = median(byLane.get("verify") ?? []);
  if (verifyP50Seconds === null || verifyP50Seconds <= 0) {
    return { verifyP50Seconds, offenders: [] };
  }
  const thresholdSeconds =
    verifyP50Seconds * (1 + thresholds.siblingLaneMaxExcessRatio);
  const offenders: SiblingLaneOffender[] = [];
  for (const [lane, durations] of byLane) {
    if (
      NON_SIBLING_LANES.has(lane) ||
      durations.length < thresholds.siblingLaneMinRuns
    ) {
      continue;
    }
    const p50Seconds = median(durations);
    const p90Seconds = nearestRankPercentile(durations, 0.9);
    if (
      p50Seconds === null ||
      p90Seconds === null ||
      p50Seconds <= thresholdSeconds + FLOAT_EPSILON
    ) {
      continue;
    }
    offenders.push({
      lane,
      runs: durations.length,
      p50Seconds,
      p90Seconds,
      verifyP50Seconds,
      excessRatio: (p50Seconds - verifyP50Seconds) / verifyP50Seconds,
    });
  }
  return {
    verifyP50Seconds,
    offenders: offenders.toSorted(
      (left, right) =>
        right.excessRatio - left.excessRatio ||
        right.p50Seconds - left.p50Seconds ||
        left.lane.localeCompare(right.lane),
    ),
  };
}

export function evaluateTruncatedLogs(
  stepLogs: readonly StepLogObservation[],
  thresholds: CiBudgetThresholds = DEFAULT_CI_BUDGET_THRESHOLDS,
): TruncatedLogOffender[] {
  const byStep = new Map<string, TruncatedLogOffender>();
  for (const entry of stepLogs) {
    if (entry.lineCount <= thresholds.truncatedLogMaxLines) continue;
    const key = `${entry.workflow}\0${entry.stepName}`;
    const existing = byStep.get(key);
    if (existing === undefined) {
      byStep.set(key, {
        workflow: entry.workflow,
        stepName: entry.stepName,
        maxLineCount: entry.lineCount,
        breachingRuns: 1,
        worstPipeline: entry.pipeline,
        worstPipelineUrl: entry.pipelineUrl,
      });
      continue;
    }
    const isNewWorst = entry.lineCount > existing.maxLineCount;
    byStep.set(key, {
      ...existing,
      breachingRuns: existing.breachingRuns + 1,
      maxLineCount: isNewWorst ? entry.lineCount : existing.maxLineCount,
      worstPipeline: isNewWorst ? entry.pipeline : existing.worstPipeline,
      worstPipelineUrl: isNewWorst
        ? entry.pipelineUrl
        : existing.worstPipelineUrl,
    });
  }
  return [...byStep.values()].toSorted(
    (left, right) =>
      right.maxLineCount - left.maxLineCount ||
      left.workflow.localeCompare(right.workflow) ||
      left.stepName.localeCompare(right.stepName),
  );
}

export function evaluateMergeTrainStats(
  mergeTrain: MergeTrainWindowStats,
  thresholds: CiBudgetThresholds = DEFAULT_CI_BUDGET_THRESHOLDS,
): {
  readonly activeWindowHours: number;
  readonly throughputPrsPerHour: number | null;
  readonly wastedVerifyHoursPerPr: number | null;
  readonly regression: MergeTrainRegressionSummary | null;
} {
  const activeMs = mergeTimeIntervalsMs(
    mergeTrain.trainRuns.map((run) => ({
      startMs: run.startedAtMs,
      endMs: run.finishedAtMs,
    })),
  );
  const activeWindowHours = activeMs / 3_600_000;
  const nonMergedRuns = mergeTrain.trainRuns.filter((run) => !run.merged);
  const nonMergedVerifyHours =
    nonMergedRuns.reduce(
      (sum, run) => sum + Math.max(0, run.verifyDurationSeconds),
      0,
    ) / 3600;
  const throughputPrsPerHour =
    activeWindowHours > 0 ? mergeTrain.mergedPrCount / activeWindowHours : null;
  const wastedVerifyHoursPerPr =
    mergeTrain.mergedPrCount > 0
      ? nonMergedVerifyHours / mergeTrain.mergedPrCount
      : null;

  if (mergeTrain.mergedPrCount < thresholds.mergeTrainMinMergedPrs) {
    return {
      activeWindowHours,
      throughputPrsPerHour,
      wastedVerifyHoursPerPr,
      regression: null,
    };
  }
  const throughputBreached =
    throughputPrsPerHour !== null &&
    throughputPrsPerHour <
      thresholds.mergeTrainMinThroughputPrsPerHour - FLOAT_EPSILON;
  const wasteBreached =
    wastedVerifyHoursPerPr !== null &&
    wastedVerifyHoursPerPr >
      thresholds.mergeTrainMaxWastedVerifyHoursPerPr + FLOAT_EPSILON;
  const regression: MergeTrainRegressionSummary | null =
    throughputBreached || wasteBreached
      ? {
          mergedPrCount: mergeTrain.mergedPrCount,
          totalTrainRuns: mergeTrain.trainRuns.length,
          nonMergedTrainRuns: nonMergedRuns.length,
          activeWindowHours,
          throughputPrsPerHour,
          nonMergedVerifyHours,
          wastedVerifyHoursPerPr: wastedVerifyHoursPerPr ?? 0,
          throughputBreached,
          wasteBreached,
        }
      : null;
  return {
    activeWindowHours,
    throughputPrsPerHour,
    wastedVerifyHoursPerPr,
    regression,
  };
}

export function evaluateCiBudgets(
  input: CiBudgetAuditInput,
  thresholds: CiBudgetThresholds = DEFAULT_CI_BUDGET_THRESHOLDS,
): CiBudgetEvaluation {
  const isoWeek = isoWeekKey(input.windowEndIso);
  const context = {
    isoWeek,
    windowStartIso: input.windowStartIso,
    windowEndIso: input.windowEndIso,
  };
  const slowVerifyTasks = evaluateSlowVerifyTasks(input.verifyRuns, thresholds);
  const hotNonCodeFiles = evaluateHotNonCodeFiles(input, thresholds);
  const siblingResult = evaluateSiblingLanes(input.laneRuns, thresholds);
  const truncatedLogs = evaluateTruncatedLogs(input.stepLogs, thresholds);
  const mergeResult = evaluateMergeTrainStats(input.mergeTrain, thresholds);

  const breaches: CiBudgetBreach[] = [
    ...(slowVerifyTasks.length > 0
      ? [formatSlowVerifyTaskBreach(slowVerifyTasks, thresholds, context)]
      : []),
    ...(hotNonCodeFiles.length > 0
      ? [formatHotNonCodeFileBreach(hotNonCodeFiles, thresholds, context)]
      : []),
    ...(siblingResult.offenders.length > 0
      ? [formatSiblingLaneBreach(siblingResult.offenders, thresholds, context)]
      : []),
    ...(truncatedLogs.length > 0
      ? [formatTruncatedLogBreach(truncatedLogs, thresholds, context)]
      : []),
    ...(mergeResult.regression === null
      ? []
      : [
          formatMergeTrainRegressionBreach(
            mergeResult.regression,
            thresholds,
            context,
          ),
        ]),
  ];

  const base = {
    isoWeek,
    windowStartIso: input.windowStartIso,
    windowEndIso: input.windowEndIso,
    windowDays: input.windowDays,
    summary: {
      verifyRunsAnalyzed: input.verifyRuns.length,
      verifyP50Seconds: siblingResult.verifyP50Seconds,
      laneSamplesAnalyzed: input.laneRuns.length,
      stepLogsInspected: input.stepLogs.length,
      mergedPrCount: input.mergeTrain.mergedPrCount,
      mergeTrainActiveHours: mergeResult.activeWindowHours,
      mergeTrainThroughputPrsPerHour: mergeResult.throughputPrsPerHour,
      mergeTrainWastedVerifyHoursPerPr: mergeResult.wastedVerifyHoursPerPr,
    },
    slowVerifyTasks,
    hotNonCodeFiles,
    slowSiblingLanes: siblingResult.offenders,
    truncatedLogs,
    mergeTrainRegression: mergeResult.regression,
    breaches,
  };

  return {
    ...base,
    reportMarkdown: formatWeeklyBudgetReport(base),
  };
}
