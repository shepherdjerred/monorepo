import { describe, expect, test } from "vitest";
import {
  OPS_EXPERIMENTS_DUE_LIMIT,
  OpsExperimentsReviewSummarySchema,
  experimentDisplayRef,
  experimentHubUrl,
} from "./index.ts";

const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

describe("OpsExperimentsReviewSummarySchema", () => {
  test("parses enriched review summary payloads", () => {
    const parsed = OpsExperimentsReviewSummarySchema.parse({
      dueCount: 2,
      runningCount: 5,
      missingEvidenceCount: 3,
      dueMissingEvidenceCount: 1,
      dueExperiments: [
        {
          id: ID,
          identifier: "EXP-12",
          title: "Warm Turbo cache",
          owner: "claude:abc",
          reviewDate: "2026-12-29",
          evidenceCount: 0,
          lastEvidenceAt: null,
          overdueDays: 1,
        },
      ],
      dueTruncated: false,
    });
    expect(parsed.runningCount).toBe(5);
    expect(parsed.missingEvidenceCount).toBe(3);
    expect(parsed.dueExperiments).toHaveLength(1);
    expect(experimentDisplayRef(parsed.dueExperiments[0]!)).toBe("EXP-12");
    expect(experimentHubUrl("EXP-12")).toMatch(/\/experiments\/EXP-12$/u);
  });

  test("accepts legacy { dueCount } payloads during rolling deploys", () => {
    const parsed = OpsExperimentsReviewSummarySchema.parse({ dueCount: 3 });
    expect(parsed).toEqual({
      dueCount: 3,
      dueExperiments: [],
      dueTruncated: false,
    });
  });

  test("rejects negative counts or payloads exceeding the due-item cap", () => {
    expect(() =>
      OpsExperimentsReviewSummarySchema.parse({ dueCount: -1 }),
    ).toThrow();
    const tooMany = Array.from(
      { length: OPS_EXPERIMENTS_DUE_LIMIT + 1 },
      (_, index) => ({
        id: ID,
        identifier: `EXP-${String(index + 1)}`,
        title: `Experiment ${String(index + 1)}`,
        owner: "jerred",
        reviewDate: "2026-12-30",
        evidenceCount: 0,
        lastEvidenceAt: null,
        overdueDays: 0,
      }),
    );
    expect(() =>
      OpsExperimentsReviewSummarySchema.parse({
        dueCount: tooMany.length,
        dueExperiments: tooMany,
      }),
    ).toThrow();
  });
});
