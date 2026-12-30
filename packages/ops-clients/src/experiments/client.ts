import {
  OpsExperimentsReviewSummarySchema,
  type OpsExperimentsReviewSummary,
} from "@shepherdjerred/ops-model/experiments.ts";
import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";

/** Matches `ops-clients` default HTTP timeout (15 s), within the 60 s ops collector activity budget. */
export const EXPERIMENTS_OPS_TIMEOUT_MS = 15_000;

export const EXPERIMENTS_REVIEW_SUMMARY_PATH = "/internal/v1/review-summary";

export async function fetchExperimentsReviewSummary(
  baseUrl: string,
  fetchImpl: Fetch = fetch,
): Promise<OpsExperimentsReviewSummary> {
  const response = await fetchImpl(
    new URL(EXPERIMENTS_REVIEW_SUMMARY_PATH, baseUrl),
    {
      signal: AbortSignal.timeout(EXPERIMENTS_OPS_TIMEOUT_MS),
      redirect: "error",
    },
  );
  if (!response.ok) {
    throw new Error(
      `Experiments review summary returned ${String(response.status)}`,
    );
  }
  return OpsExperimentsReviewSummarySchema.parse(await response.json());
}
