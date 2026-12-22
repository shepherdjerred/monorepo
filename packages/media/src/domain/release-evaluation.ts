import type { ProgressiveRank } from "#shared/quality-guide/contract.ts";

export type MatchedFormat = {
  name: string;
  score: number;
};

export type ReleaseEvaluation = {
  accepted: boolean;
  reasons: string[];
  qualityRank: number;
  score: number;
  matchedFormats?: MatchedFormat[];
  fallbackDistanceBytes?: number;
  progressive?: ProgressiveRank;
};

export function acceptedFallbackReasons(evaluation: ReleaseEvaluation) {
  return evaluation.fallbackDistanceBytes === undefined
    ? []
    : evaluation.reasons;
}
