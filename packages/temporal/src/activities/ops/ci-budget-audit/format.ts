import {
  budgetDedupeKey,
  budgetIssueMarker,
  budgetWeekMarker,
  CI_BUDGET_TITLE_PREFIX,
  formatFixed,
  formatMinutes,
  formatPercent,
  markdownTable,
  type AuditWindowContext,
} from "./markdown.ts";
import type {
  CiBudgetBreach,
  CiBudgetEvaluation,
  CiBudgetThresholds,
  HotNonCodeFileOffender,
  MergeTrainRegressionSummary,
  SiblingLaneOffender,
  SlowVerifyTaskOffender,
  TruncatedLogOffender,
} from "./types.ts";

const MAX_TABLE_ROWS = 20;

function windowLine(context: AuditWindowContext): string {
  return `Audit week **${context.isoWeek}** (\`${context.windowStartIso}\` -> \`${context.windowEndIso}\`).`;
}

function buildBreachBodies(input: {
  readonly dedupeKey: string;
  readonly context: AuditWindowContext;
  readonly summary: string;
  readonly guidance: string;
  readonly evidenceTableMarkdown: string;
}): {
  readonly issueBodyMarkdown: string;
  readonly weeklyCommentMarkdown: string;
} {
  const header = windowLine(input.context);
  const issueBodyMarkdown = [
    header,
    "",
    input.summary,
    "",
    "## Evidence",
    "",
    input.evidenceTableMarkdown,
    "",
    "## Recommended Action",
    "",
    input.guidance,
    "",
    budgetIssueMarker(input.dedupeKey),
    budgetWeekMarker(input.dedupeKey, input.context.isoWeek),
  ].join("\n");

  const weeklyCommentMarkdown = [
    `### Weekly CI Budget Update (${input.context.isoWeek})`,
    "",
    header,
    "",
    input.summary,
    "",
    input.evidenceTableMarkdown,
    "",
    budgetWeekMarker(input.dedupeKey, input.context.isoWeek),
  ].join("\n");

  return { issueBodyMarkdown, weeklyCommentMarkdown };
}

export function formatSlowVerifyTaskBreach(
  offenders: readonly SlowVerifyTaskOffender[],
  thresholds: CiBudgetThresholds,
  context: AuditWindowContext,
): CiBudgetBreach {
  const category = "slow-verify-task" as const;
  const dedupeKey = budgetDedupeKey(category);
  const limitMinutes = (thresholds.slowVerifyTaskP50Seconds / 60).toFixed(1);
  const table = markdownTable(
    ["Task", "Uncached Runs", "p50", "p90", "Max", "Total CPU-min"],
    offenders
      .slice(0, MAX_TABLE_ROWS)
      .map((row) => [
        `\`${row.taskId}\``,
        String(row.runs),
        formatMinutes(row.p50Seconds),
        formatMinutes(row.p90Seconds),
        formatMinutes(row.maxSeconds),
        formatFixed(row.totalCpuMinutes),
      ]),
  );
  const summary = `${String(offenders.length)} \`verify\` Turbo task(s) exceeded the ${limitMinutes}m (${String(thresholds.slowVerifyTaskP50Seconds)}s) p50 budget across >= ${String(thresholds.slowVerifyTaskMinRuns)} uncached runs.`;
  const bodies = buildBreachBodies({
    dedupeKey,
    context,
    summary,
    guidance:
      "Shard slow test/check tasks into smaller CI groups in `ci-tests.json` or move heavy suites to the `extended` tier if they exceed the 3.0m p50 ceiling.",
    evidenceTableMarkdown: table,
  });
  return {
    category,
    dedupeKey,
    title: `${CI_BUDGET_TITLE_PREFIX} Slow verify tasks exceeding ${limitMinutes}m p50 (sharding candidates)`,
    summary,
    urgency: "medium",
    impact: "high",
    effort: "m",
    evidenceTableMarkdown: table,
    ...bodies,
  };
}

export function formatHotNonCodeFileBreach(
  offenders: readonly HotNonCodeFileOffender[],
  thresholds: CiBudgetThresholds,
  context: AuditWindowContext,
): CiBudgetBreach {
  const category = "hot-non-code-file" as const;
  const dedupeKey = budgetDedupeKey(category);
  const table = markdownTable(
    [
      "File",
      "Invalidations",
      "Affected Tasks",
      "CPU-min / Edit",
      "Weekly CPU-min",
    ],
    offenders
      .slice(0, MAX_TABLE_ROWS)
      .map((row) => [
        `\`${row.file}\``,
        String(row.invalidations),
        String(row.affectedTasks),
        formatFixed(row.cpuMinutesPerEdit),
        formatFixed(row.weeklyCpuMinutes),
      ]),
  );
  const summary = `${String(offenders.length)} non-code/doc/test file(s) (\`README.md\`, \`AGENTS.md\`, \`CLAUDE.md\`, or \`*.test.ts\`) exceeded ${String(thresholds.hotNonCodeWeeklyCpuMinutes)} CPU-min/week of Turbo cache invalidations.`;
  const bodies = buildBreachBodies({
    dedupeKey,
    context,
    summary,
    guidance:
      "Tighten `turbo.json` task `inputs` so edits to docs, agent guidance, or isolated test files do not invalidate unrelated builds, typechecks, or downstream tasks.",
    evidenceTableMarkdown: table,
  });
  return {
    category,
    dedupeKey,
    title: `${CI_BUDGET_TITLE_PREFIX} Hot non-code/doc/test files exceeding ${String(thresholds.hotNonCodeWeeklyCpuMinutes)} CPU-min/week (Turbo input tightening)`,
    summary,
    urgency: "medium",
    impact: "high",
    effort: "s",
    evidenceTableMarkdown: table,
    ...bodies,
  };
}

export function formatSiblingLaneBreach(
  offenders: readonly SiblingLaneOffender[],
  thresholds: CiBudgetThresholds,
  context: AuditWindowContext,
): CiBudgetBreach {
  const category = "sibling-lane-slower-than-verify" as const;
  const dedupeKey = budgetDedupeKey(category);
  const maxExcessPct = Math.round(thresholds.siblingLaneMaxExcessRatio * 100);
  const table = markdownTable(
    [
      "Workflow Lane",
      "Runs",
      "Lane p50",
      "Lane p90",
      "verify p50",
      "vs verify",
    ],
    offenders
      .slice(0, MAX_TABLE_ROWS)
      .map((row) => [
        `\`${row.lane}\``,
        String(row.runs),
        formatMinutes(row.p50Seconds),
        formatMinutes(row.p90Seconds),
        formatMinutes(row.verifyP50Seconds),
        formatPercent(row.excessRatio),
      ]),
  );
  const summary = `${String(offenders.length)} sibling PR/Merge Train workflow lane(s) exceeded \`verify\` p50 by > ${String(maxExcessPct)}% across >= ${String(thresholds.siblingLaneMinRuns)} runs.`;
  const bodies = buildBreachBodies({
    dedupeKey,
    context,
    summary,
    guidance:
      "Partition or parallelize slow sibling lanes (for example Playwright or Scout design-audit shards) so `verify` remains the pipeline critical path.",
    evidenceTableMarkdown: table,
  });
  return {
    category,
    dedupeKey,
    title: `${CI_BUDGET_TITLE_PREFIX} Sibling CI lanes outrunning verify by >${String(maxExcessPct)}% (parallelization candidates)`,
    summary,
    urgency: "medium",
    impact: "high",
    effort: "m",
    evidenceTableMarkdown: table,
    ...bodies,
  };
}

export function formatTruncatedLogBreach(
  offenders: readonly TruncatedLogOffender[],
  thresholds: CiBudgetThresholds,
  context: AuditWindowContext,
): CiBudgetBreach {
  const category = "truncated-ci-logs" as const;
  const dedupeKey = budgetDedupeKey(category);
  const table = markdownTable(
    ["Workflow", "Step", "Max Lines", "Breaching Runs", "Worst Pipeline"],
    offenders
      .slice(0, MAX_TABLE_ROWS)
      .map((row) => [
        `\`${row.workflow}\``,
        `\`${row.stepName}\``,
        row.maxLineCount.toLocaleString("en-US"),
        String(row.breachingRuns),
        `[#${String(row.worstPipeline)}](${row.worstPipelineUrl})`,
      ]),
  );
  const summary = `${String(offenders.length)} CI workflow step(s) exceeded ${thresholds.truncatedLogMaxLines.toLocaleString("en-US")} log lines (approaching Woodpecker's ~5,600-line truncation ceiling).`;
  const bodies = buildBreachBodies({
    dedupeKey,
    context,
    summary,
    guidance:
      "Reduce verbose build/test output (for example quiet Vite/bundler logging or summary reporters) so failure diagnostics are never truncated by Woodpecker.",
    evidenceTableMarkdown: table,
  });
  return {
    category,
    dedupeKey,
    title: `${CI_BUDGET_TITLE_PREFIX} CI workflow steps approaching log truncation ceiling (>${thresholds.truncatedLogMaxLines.toLocaleString("en-US")} lines)`,
    summary,
    urgency: "medium",
    impact: "medium",
    effort: "s",
    evidenceTableMarkdown: table,
    ...bodies,
  };
}

export function formatMergeTrainRegressionBreach(
  regression: MergeTrainRegressionSummary,
  thresholds: CiBudgetThresholds,
  context: AuditWindowContext,
): CiBudgetBreach {
  const category = "merge-train-regression" as const;
  const dedupeKey = budgetDedupeKey(category);
  const throughputDisplay =
    regression.throughputPrsPerHour === null
      ? "n/a"
      : `${formatFixed(regression.throughputPrsPerHour, 2)} PRs/hr`;
  const table = markdownTable(
    ["Metric", "Observed (7d)", "Budget", "Status"],
    [
      [
        "Merged PRs",
        String(regression.mergedPrCount),
        `>= ${String(thresholds.mergeTrainMinMergedPrs)} PRs (gate)`,
        "Active",
      ],
      [
        "Active-Window Throughput",
        `${throughputDisplay} (${formatFixed(regression.activeWindowHours, 2)} active hrs)`,
        `>= ${formatFixed(thresholds.mergeTrainMinThroughputPrsPerHour)} PRs/hr`,
        regression.throughputBreached ? "BREACH" : "OK",
      ],
      [
        "Non-Merged Train Verify Waste",
        `${formatFixed(regression.wastedVerifyHoursPerPr, 2)} hrs/PR (${formatFixed(regression.nonMergedVerifyHours, 2)} hrs across ${String(regression.nonMergedTrainRuns)}/${String(regression.totalTrainRuns)} runs)`,
        `<= ${formatFixed(thresholds.mergeTrainMaxWastedVerifyHoursPerPr)} hrs/PR`,
        regression.wasteBreached ? "BREACH" : "OK",
      ],
    ],
  );
  const reasons = [
    ...(regression.throughputBreached
      ? [
          `active-window throughput dropped to ${throughputDisplay} (< ${formatFixed(thresholds.mergeTrainMinThroughputPrsPerHour)} PRs/hr)`,
        ]
      : []),
    ...(regression.wasteBreached
      ? [
          `non-merged train verify waste reached ${formatFixed(regression.wastedVerifyHoursPerPr, 2)} hrs/PR (> ${formatFixed(thresholds.mergeTrainMaxWastedVerifyHoursPerPr)} hrs/PR)`,
        ]
      : []),
  ];
  const summary = `Merge Train efficiency regressed over ${String(regression.mergedPrCount)} merged PRs: ${reasons.join(" and ")}.`;
  const bodies = buildBreachBodies({
    dedupeKey,
    context,
    summary,
    guidance:
      "Inspect Merge Train bisections, flaky lanes, and stale-base evictions on Hub `/merge` and Woodpecker `merge-train/*` pipelines to restore throughput and cut wasted verify hours.",
    evidenceTableMarkdown: table,
  });
  return {
    category,
    dedupeKey,
    title: `${CI_BUDGET_TITLE_PREFIX} Merge Train throughput or verify-waste regression`,
    summary,
    urgency: "high",
    impact: "high",
    effort: "m",
    evidenceTableMarkdown: table,
    ...bodies,
  };
}

export function formatWeeklyBudgetReport(
  evaluation: Omit<CiBudgetEvaluation, "reportMarkdown">,
): string {
  const { summary } = evaluation;
  const overviewTable = markdownTable(
    ["Signal", "7-Day Value"],
    [
      ["Audit Week", evaluation.isoWeek],
      [
        "Window",
        `\`${evaluation.windowStartIso}\` -> \`${evaluation.windowEndIso}\``,
      ],
      ["Verify Runs Analyzed", String(summary.verifyRunsAnalyzed)],
      [
        "verify Workflow p50",
        summary.verifyP50Seconds === null
          ? "n/a"
          : formatMinutes(summary.verifyP50Seconds),
      ],
      ["Workflow Lane Samples", String(summary.laneSamplesAnalyzed)],
      ["Step Logs Inspected", String(summary.stepLogsInspected)],
      ["Merged PRs (7d)", String(summary.mergedPrCount)],
      [
        "Merge Train Active Hours",
        `${formatFixed(summary.mergeTrainActiveHours, 2)} hrs`,
      ],
      [
        "Merge Train Throughput",
        summary.mergeTrainThroughputPrsPerHour === null
          ? "n/a"
          : `${formatFixed(summary.mergeTrainThroughputPrsPerHour, 2)} PRs/hr`,
      ],
      [
        "Non-Merged Verify Waste",
        summary.mergeTrainWastedVerifyHoursPerPr === null
          ? "n/a"
          : `${formatFixed(summary.mergeTrainWastedVerifyHoursPerPr, 2)} hrs/PR`,
      ],
      ["Budget Breaches", String(evaluation.breaches.length)],
    ],
  );
  if (evaluation.breaches.length === 0) {
    return [
      `# Weekly CI Budget Audit (${evaluation.isoWeek})`,
      "",
      "All 5 CI health budgets passed. Zero Tracker issues created or updated.",
      "",
      overviewTable,
    ].join("\n");
  }
  const sections = evaluation.breaches.flatMap((breach) => [
    "",
    `## ${breach.title}`,
    "",
    breach.summary,
    "",
    breach.evidenceTableMarkdown,
  ]);
  return [
    `# Weekly CI Budget Audit (${evaluation.isoWeek})`,
    "",
    overviewTable,
    ...sections,
  ].join("\n");
}
