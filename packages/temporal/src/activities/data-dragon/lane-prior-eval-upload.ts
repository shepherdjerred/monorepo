import { z } from "zod/v4";
import {
  uploadEvalToTestEngine,
  type EvalCaseInput,
  type EvalMetricInput,
  type EvalUploadPayload,
  type UploadEvalResult,
} from "@shepherdjerred/root-scripts/lib/ci/test-engine-eval-upload.ts";
import { lanePriorEvalReportPath } from "./data-dragon-lane-priors.ts";

const AccuracyBucketSchema = z.object({
  correct: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  accuracy: z.number(),
});

const WorstExampleSchema = z.object({
  participantKey: z.string().min(1),
  championId: z.number().int(),
  actualLane: z.string().min(1),
  guessedLane: z.string().min(1),
});

export const LanePriorEvalReportSchema = z.object({
  generatedAt: z.iso.datetime({ offset: true }),
  source: z
    .object({
      sampleSize: z.number().int().positive().optional(),
      seed: z.string().min(1).optional(),
    })
    .optional(),
  threshold: z.number(),
  matchCount: z.number().int().nonnegative(),
  participantCount: z.number().int().nonnegative(),
  correctParticipantCount: z.number().int().nonnegative(),
  participantAccuracy: z.number(),
  perLaneAccuracy: z.record(z.string(), AccuracyBucketSchema),
  perQueueAccuracy: z.record(z.string(), AccuracyBucketSchema).optional(),
  worstExamples: z.array(WorstExampleSchema).default([]),
});

export type LanePriorEvalReport = z.infer<typeof LanePriorEvalReportSchema>;

const MAX_WORST_EXAMPLE_CASES = 25;

export function buildLanePriorEvalPayload(input: {
  readonly report: LanePriorEvalReport;
  readonly commitSha: string;
  readonly branch: string;
  readonly durationMs: number;
}): EvalUploadPayload {
  const { report } = input;
  const passed = report.participantAccuracy >= report.threshold;

  const metrics: EvalMetricInput[] = [
    {
      name: "participant_accuracy",
      value: report.participantAccuracy,
      unit: "ratio",
      threshold: report.threshold,
      comparator: "gte",
      passed,
    },
    {
      name: "match_count",
      value: report.matchCount,
      unit: "count",
      passed: report.matchCount > 0,
    },
    {
      name: "participant_count",
      value: report.participantCount,
      unit: "count",
      passed: report.participantCount > 0,
    },
  ];

  const cases: EvalCaseInput[] = [];
  for (const [lane, bucket] of Object.entries(report.perLaneAccuracy)) {
    const lanePassed = bucket.accuracy >= report.threshold;
    metrics.push({
      name: `lane.${lane}`,
      value: bucket.accuracy,
      unit: "ratio",
      threshold: report.threshold,
      comparator: "gte",
      passed: lanePassed,
    });
    cases.push({
      caseName: `lane:${lane}`,
      status: lanePassed ? "passed" : "failed",
      score: bucket.accuracy,
      durationMs: 0,
      detail: `${bucket.correct.toString()}/${bucket.total.toString()}`,
    });
  }

  for (const [queueId, bucket] of Object.entries(
    report.perQueueAccuracy ?? {},
  )) {
    metrics.push({
      name: `queue.${queueId}`,
      value: bucket.accuracy,
      unit: "ratio",
      passed: bucket.accuracy >= report.threshold,
    });
  }

  for (const example of report.worstExamples.slice(
    0,
    MAX_WORST_EXAMPLE_CASES,
  )) {
    cases.push({
      caseName: `misclassified:${example.participantKey}`,
      status: "failed",
      score: 0,
      durationMs: 0,
      detail: `champ=${example.championId.toString()} actual=${example.actualLane} guessed=${example.guessedLane}`,
    });
  }

  return {
    suite: "scout-lane-priors",
    workspace: "@scout-for-lol/data",
    cadence: "scheduled",
    target: report.source?.seed ?? `holdout-${report.matchCount.toString()}`,
    commitSha: input.commitSha,
    branch: input.branch,
    status: passed ? "passed" : "failed",
    primaryMetricName: "participant_accuracy",
    primaryMetricValue: report.participantAccuracy,
    primaryMetricUnit: "ratio",
    primaryThreshold: report.threshold,
    durationMs: Math.max(0, Math.round(input.durationMs)),
    startedAt: report.generatedAt,
    metrics,
    cases,
  };
}

/**
 * Best-effort upload of the freshly evaluated lane-prior report to Test Engine.
 * Never throws so the weekly refresh never fails if Test Engine is unreachable.
 */
export async function reportLanePriorEvalToTestEngine(input: {
  readonly repoDir: string;
  readonly durationMs: number;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly upload?: typeof uploadEvalToTestEngine | undefined;
}): Promise<UploadEvalResult | undefined> {
  try {
    const reportPath = lanePriorEvalReportPath(input.repoDir);
    const rawJson = await Bun.file(reportPath).text();
    const report = LanePriorEvalReportSchema.parse(JSON.parse(rawJson));
    const headProc = Bun.spawn(["git", "rev-parse", "HEAD"], {
      cwd: input.repoDir,
      stdout: "pipe",
      stderr: "ignore",
      env: Bun.env,
      windowsHide: true,
    });
    const stdoutText = await new Response(headProc.stdout).text();
    const commitSha =
      (await headProc.exited) === 0
        ? stdoutText.trim() || "unknown"
        : "unknown";
    const payload = buildLanePriorEvalPayload({
      report,
      commitSha,
      branch: "main",
      durationMs: input.durationMs,
    });
    const uploader = input.upload ?? uploadEvalToTestEngine;
    return await uploader({
      payload,
      rawArtifactJson: rawJson,
      rawArtifactFilename: "lane-priors.eval-report.json",
      cwd: input.repoDir,
      env: input.env,
    });
  } catch {
    return undefined;
  }
}
