import { z } from "zod";
import type {
  DeterministicCheckName,
  DeterministicGrade,
  DeterministicSummary,
} from "./grade-deterministic.ts";
import {
  MIN_ITEM_SCORE,
  MIN_MEAN_SCORE,
  type QualityGrade,
  type QualitySummary,
} from "./grade-quality.ts";

export type EvalMode = "baseline-live" | "golden" | "live";

const CheckAggregateSchema = z.object({
  passed: z.number(),
  total: z.number(),
  passRatePct: z.number(),
});

export const BaselineComparisonSchema = z.object({
  generatedAt: z.string(),
  mode: z.string(),
  deterministic: z.object({
    total: z.number(),
    overallPassed: z.number(),
    overallPassRatePct: z.number(),
    checks: z.record(z.string(), CheckAggregateSchema),
  }),
  quality: z
    .object({
      model: z.string(),
      summary: z.object({
        overallMean: z.number(),
        criticalFloorFailures: z.number(),
      }),
    })
    .optional(),
});
export type BaselineComparison = z.infer<typeof BaselineComparisonSchema>;

export type EvalReport = {
  readonly generatedAt: string;
  readonly mode: EvalMode;
  readonly source: string;
  readonly httpCheckEnabled: boolean;
  readonly deterministic: DeterministicSummary;
  readonly deterministicGrades: readonly DeterministicGrade[];
  readonly quality?: {
    readonly model: string;
    readonly summary: QualitySummary;
    readonly grades: readonly QualityGrade[];
  };
  readonly gatesPassed: boolean;
};

const CHECK_ORDER: readonly DeterministicCheckName[] = [
  "accounted",
  "hasUsefulNotes",
  "linksVerified",
  "officialNotesPreferred",
  "targetVersionGrounded",
  "honestProvenance",
];

const CHECK_LABELS: Readonly<Record<DeterministicCheckName, string>> = {
  accounted: "Accounted",
  hasUsefulNotes: "Useful notes",
  linksVerified: "Links verified",
  officialNotesPreferred: "Official notes preferred",
  targetVersionGrounded: "Target version grounded",
  honestProvenance: "Honest provenance",
};

function escapeCell(text: string): string {
  return text.replaceAll("|", String.raw`\|`);
}

function formatDeltaPct(before: number, after: number): string {
  const diff = Math.round((after - before) * 10) / 10;
  return `${diff > 0 ? "+" : ""}${diff.toFixed(1)}pp`;
}

function scoreGate(score: number): string {
  return score >= MIN_MEAN_SCORE ? "PASS" : "FAIL";
}

function formatComparisonSection(
  baseline: BaselineComparison,
  current: EvalReport,
): string[] {
  const bDet = baseline.deterministic;
  const cDet = current.deterministic;
  const lines = [
    "## Before vs After Comparison",
    "",
    `Baseline: \`${baseline.mode}\` (${baseline.generatedAt}, n=${String(bDet.total)})`,
    "",
    "| Metric | Before | After | Delta |",
    "| --- | ---: | ---: | ---: |",
    `| **Overall deterministic pass** | ${bDet.overallPassRatePct.toFixed(1)}% (${String(bDet.overallPassed)}/${String(bDet.total)}) | ${cDet.overallPassRatePct.toFixed(1)}% (${String(cDet.overallPassed)}/${String(cDet.total)}) | ${formatDeltaPct(bDet.overallPassRatePct, cDet.overallPassRatePct)} |`,
    ...CHECK_ORDER.flatMap((name) => {
      const b = bDet.checks[name];
      if (b === undefined) return [];
      const c = cDet.checks[name];
      return [
        `| ${CHECK_LABELS[name]} | ${b.passRatePct.toFixed(1)}% (${String(b.passed)}/${String(b.total)}) | ${c.passRatePct.toFixed(1)}% (${String(c.passed)}/${String(c.total)}) | ${formatDeltaPct(b.passRatePct, c.passRatePct)} |`,
      ];
    }),
  ];
  if (baseline.quality !== undefined && current.quality !== undefined) {
    const bq = baseline.quality.summary;
    const cq = current.quality.summary;
    const diff = Math.round((cq.overallMean - bq.overallMean) * 100) / 100;
    lines.push(
      `| LLM overall mean (${current.quality.model}) | ${bq.overallMean.toFixed(2)} | ${cq.overallMean.toFixed(2)} | ${diff > 0 ? "+" : ""}${diff.toFixed(2)} |`,
      `| LLM critical floor failures (<=2) | ${String(bq.criticalFloorFailures)} | ${String(cq.criticalFloorFailures)} | ${String(cq.criticalFloorFailures - bq.criticalFloorFailures)} |`,
    );
  }
  lines.push("");
  return lines;
}

function formatDeterministicSection(
  deterministic: DeterministicSummary,
): string[] {
  const statePairs = Object.entries(deterministic.byState)
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([key, count]) => `${key}=${String(count)}`);
  const reasonPairs = Object.entries(deterministic.byReason)
    .toSorted(([, a], [, b]) => b - a)
    .map(([key, count]) => `${key}=${String(count)}`);
  return [
    "## Deterministic Checks",
    "",
    "| Check | Passed | Total | Rate |",
    "| --- | ---: | ---: | ---: |",
    ...CHECK_ORDER.map((name) => {
      const agg = deterministic.checks[name];
      return `| ${CHECK_LABELS[name]} | ${String(agg.passed)} | ${String(agg.total)} | ${agg.passRatePct.toFixed(1)}% |`;
    }),
    "",
    `- **By state**: ${statePairs.join(", ") || "none"}`,
    `- **By reason**: ${reasonPairs.join(", ") || "none"}`,
    "",
  ];
}

function formatQualitySection(
  quality: NonNullable<EvalReport["quality"]>,
): string[] {
  const qs = quality.summary;
  return [
    `## LLM Quality Judge (\`${quality.model}\`)`,
    "",
    `- **Gate**: ${qs.passesGate ? "PASS" : "FAIL"} (mean >= ${MIN_MEAN_SCORE.toFixed(1)} per dimension, 0 items < ${String(MIN_ITEM_SCORE)} on readability/usefulness/grounding)`,
    `- **Judged**: ${String(qs.total)} item(s) — pass=${String(qs.verdictCounts.pass)}, needs-work=${String(qs.verdictCounts["needs-work"])}, fail=${String(qs.verdictCounts.fail)}`,
    `- **Critical floor failures (<=2)**: ${String(qs.criticalFloorFailures)}`,
    "",
    "| Dimension | Mean (1-5) | Gate |",
    "| --- | ---: | --- |",
    `| Readability | ${qs.meanReadability.toFixed(2)} | ${scoreGate(qs.meanReadability)} |`,
    `| Usefulness | ${qs.meanUsefulness.toFixed(2)} | ${scoreGate(qs.meanUsefulness)} |`,
    `| Grounding | ${qs.meanGrounding.toFixed(2)} | ${scoreGate(qs.meanGrounding)} |`,
    `| Link quality | ${qs.meanLinkQuality.toFixed(2)} | ${scoreGate(qs.meanLinkQuality)} |`,
    `| **Overall** | **${qs.overallMean.toFixed(2)}** | ${qs.passesGate ? "PASS" : "FAIL"} |`,
    "",
  ];
}

function formatBottomTables(report: EvalReport): string[] {
  const lines: string[] = [];
  const bottomDet = report.deterministic.failingItems.slice(0, 10);
  if (bottomDet.length > 0) {
    lines.push(
      `## Bottom ${String(bottomDet.length)} Deterministic Failures`,
      "",
      "| Package | State | Reason | Failed Checks | First Detail |",
      "| --- | --- | --- | --- | --- |",
      ...bottomDet.map((item) => {
        const firstFailed = item.failedChecks[0];
        const detail =
          firstFailed === undefined ? "" : item.checks[firstFailed].detail;
        return `| \`${item.packageName}\` | ${item.state} | ${item.reason ?? "none"} | ${item.failedChecks.join(", ")} | ${escapeCell(detail)} |`;
      }),
      "",
    );
  }
  const bottomQuality = report.quality?.summary.lowestItems.slice(0, 10) ?? [];
  if (bottomQuality.length > 0) {
    lines.push(
      `## Bottom ${String(bottomQuality.length)} LLM Quality Scores`,
      "",
      "| Package | R / U / G / L | Mean | Verdict | Top Defect |",
      "| --- | --- | ---: | --- | --- |",
      ...bottomQuality.map((item) => {
        const s = item.score;
        const scores = `${String(s.readability)}/${String(s.usefulness)}/${String(s.grounding)}/${String(s.linkQuality)}`;
        return `| \`${item.packageName}\` | ${scores} | ${item.meanScore.toFixed(2)} | ${s.verdict} | ${escapeCell(s.defects[0] ?? "—")} |`;
      }),
      "",
    );
  }
  return lines;
}

export function formatMarkdownReport(
  report: EvalReport,
  baseline?: BaselineComparison,
): string {
  const det = report.deterministic;
  return [
    `# Renovate Release-Notes Eval Scorecard (${report.mode})`,
    "",
    `- **Generated**: ${report.generatedAt}`,
    `- **Source**: \`${report.source}\``,
    `- **HTTP link check**: ${report.httpCheckEnabled ? "enabled" : "skipped"}`,
    `- **Verdict**: ${report.gatesPassed ? "PASS" : "FAIL"} (${String(det.overallPassed)}/${String(det.total)} deterministic pass, ${det.overallPassRatePct.toFixed(1)}%)`,
    "",
    ...(baseline === undefined
      ? []
      : formatComparisonSection(baseline, report)),
    ...formatDeterministicSection(det),
    ...(report.quality === undefined
      ? []
      : formatQualitySection(report.quality)),
    ...formatBottomTables(report),
  ].join("\n");
}
