import type { z } from "zod";
import type {
  ExperimentReviewSummarySchema,
  ExperimentSummary,
} from "./contract.ts";
import { isDue } from "./domain.ts";

const DAY_MS = 86_400_000;
const REVIEW_SUMMARY_DUE_LIMIT = 20;

type ExperimentReviewSummary = z.infer<typeof ExperimentReviewSummarySchema>;
type DueExperimentSummary = ExperimentReviewSummary["dueExperiments"][number];

function overdueDaysFor(reviewDate: string, today: string): number {
  const diff =
    Date.parse(`${today}T00:00:00.000Z`) -
    Date.parse(`${reviewDate}T00:00:00.000Z`);
  return Number.isFinite(diff) ? Math.max(0, Math.round(diff / DAY_MS)) : 0;
}

function summarizeRunningExperiments(
  running: readonly ExperimentSummary[],
  today: string,
): ExperimentReviewSummary {
  const due = running
    .flatMap((item) =>
      isDue(item, today) && item.reviewDate !== null
        ? [{ ...item, reviewDate: item.reviewDate }]
        : [],
    )
    .toSorted(
      (a, b) =>
        a.reviewDate.localeCompare(b.reviewDate) || a.id.localeCompare(b.id),
    );
  const dueExperiments: DueExperimentSummary[] = due
    .slice(0, REVIEW_SUMMARY_DUE_LIMIT)
    .map((item) => ({
      id: item.id,
      ...(item.identifier === undefined ? {} : { identifier: item.identifier }),
      title: item.title,
      owner: item.owner,
      reviewDate: item.reviewDate,
      evidenceCount: item.evidenceCount,
      lastEvidenceAt: item.lastEvidenceAt,
      overdueDays: overdueDaysFor(item.reviewDate, today),
    }));
  return {
    dueCount: due.length,
    runningCount: running.length,
    missingEvidenceCount: running.filter((item) => item.evidenceCount === 0)
      .length,
    dueMissingEvidenceCount: due.filter((item) => item.evidenceCount === 0)
      .length,
    dueExperiments,
    dueTruncated: due.length > dueExperiments.length,
  };
}

export const ExperimentLifecycleSummary = {
  dueLimit: REVIEW_SUMMARY_DUE_LIMIT,
  summarizeRunningExperiments,
};
