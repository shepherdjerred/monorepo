import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { LANE_PRIOR_EVAL_REPORT_PATH } from "./data-dragon-lane-priors.ts";
import {
  buildLanePriorEvalPayload,
  LanePriorEvalReportSchema,
  reportLanePriorEvalToTestEngine,
} from "./lane-prior-eval-upload.ts";

const SAMPLE_REPORT = {
  generatedAt: "2026-12-12T15:01:07.944Z",
  source: {
    sampleSize: 100,
    seed: "scout-lane-priors-patch-cadence-v1",
  },
  threshold: 0.95,
  matchCount: 100,
  participantCount: 1000,
  correctParticipantCount: 983,
  participantAccuracy: 0.983,
  perLaneAccuracy: {
    top: { correct: 194, total: 200, accuracy: 0.97 },
    jungle: { correct: 200, total: 200, accuracy: 1 },
  },
  perQueueAccuracy: {
    "420": { correct: 820, total: 830, accuracy: 0.988 },
  },
  worstExamples: [
    {
      participantKey: "KR_1:6",
      championId: 112,
      actualLane: "top",
      guessedLane: "middle",
    },
  ],
};

describe("lane-prior eval upload", () => {
  test("maps lane-priors eval report to scheduled Test Engine eval payload", () => {
    const parsed = LanePriorEvalReportSchema.parse(SAMPLE_REPORT);
    const payload = buildLanePriorEvalPayload({
      report: parsed,
      commitSha: "a".repeat(40),
      branch: "main",
      durationMs: 12_345,
    });
    expect(payload.suite).toBe("scout-lane-priors");
    expect(payload.workspace).toBe("@scout-for-lol/data");
    expect(payload.cadence).toBe("scheduled");
    expect(payload.status).toBe("passed");
    expect(payload.primaryMetricName).toBe("participant_accuracy");
    expect(payload.primaryMetricValue).toBe(0.983);
    expect(payload.primaryThreshold).toBe(0.95);
    expect(payload.metrics?.map((metric) => metric.name)).toEqual([
      "participant_accuracy",
      "match_count",
      "participant_count",
      "lane.top",
      "lane.jungle",
      "queue.420",
    ]);
    expect(payload.cases?.map((item) => item.caseName)).toEqual([
      "lane:top",
      "lane:jungle",
      "misclassified:KR_1:6",
    ]);
  });

  test("reads report from repoDir and invokes uploader best-effort", async () => {
    const temp = await mkdtemp(path.join(os.tmpdir(), "lane-prior-eval-"));
    try {
      const fullPath = path.join(temp, LANE_PRIOR_EVAL_REPORT_PATH);
      await mkdir(path.dirname(fullPath), { recursive: true });
      await Bun.write(fullPath, JSON.stringify(SAMPLE_REPORT));

      let capturedSuite: string | undefined;
      let capturedRaw: string | undefined;
      const result = await reportLanePriorEvalToTestEngine({
        repoDir: temp,
        durationMs: 5000,
        upload: async (options) => {
          capturedSuite = options.payload.suite;
          capturedRaw = options.rawArtifactJson;
          return {
            skipped: false,
            s3Uploaded: true,
            ingestPosted: true,
            s3Prefix: "evals/scout-lane-priors/test",
            evalRunId: "eval-1",
          };
        },
      });
      expect(result?.ingestPosted).toBe(true);
      expect(capturedSuite).toBe("scout-lane-priors");
      expect(capturedRaw).toContain('"participantAccuracy":0.983');
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });
});
