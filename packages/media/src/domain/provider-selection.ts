import type { ProgressiveRank } from "#shared/quality-guide/contract.ts";
import {
  providerTier,
  providerTierBonus,
  type ProviderTier,
} from "./provider-tier.ts";

export type ProviderSelection = {
  priority: number;
  minimumSeeders: number;
  delaySeconds: number;
  bypassAtHighestQuality: boolean;
};

export function evaluateProviderSelection(input: {
  policy: ProviderSelection;
  seeders: number | null;
  firstSeenAt: number;
  now: number;
  qualityRank: number;
  highestQualityRank: number;
  rejected: boolean;
}): { accepted: boolean; reason: string | null; eligibleAt: number | null } {
  if (input.rejected)
    return {
      accepted: false,
      reason: "release_previously_rejected",
      eligibleAt: null,
    };
  if (
    input.policy.minimumSeeders > 0 &&
    (input.seeders === null || input.seeders < input.policy.minimumSeeders)
  )
    return {
      accepted: false,
      reason: "minimum_seeders_not_met",
      eligibleAt: null,
    };
  if (input.firstSeenAt > input.now)
    return {
      accepted: false,
      reason: "release_observation_clock_invalid",
      eligibleAt: null,
    };
  const bypass =
    input.policy.bypassAtHighestQuality &&
    input.qualityRank >= 0 &&
    input.qualityRank === input.highestQualityRank;
  const eligibleAt = input.firstSeenAt + input.policy.delaySeconds * 1000;
  return !bypass && eligibleAt > input.now
    ? { accepted: false, reason: "release_delay_pending", eligibleAt }
    : { accepted: true, reason: null, eligibleAt: null };
}

type RankedProviderCandidate = {
  rank: number;
  score: number;
  priority: number;
  id: string;
  providerId?: string | undefined;
  providerTier?: ProviderTier | undefined;
  fallbackDistanceBytes?: number | undefined;
  seeders?: number | null | undefined;
  progressive?: ProgressiveRank | undefined;
};

function candidateTierBonus(candidate: RankedProviderCandidate): number {
  if (candidate.providerTier !== undefined) {
    return providerTierBonus(candidate.providerTier);
  }
  if (candidate.providerId !== undefined) {
    return providerTierBonus(providerTier(candidate.providerId));
  }
  return 0;
}

/** Three independent seeds provide headroom if a source disappears.
 * Popularity within the same band stays a tiebreaker behind guide preference. */
function viability(candidate: RankedProviderCandidate) {
  if (candidate.progressive === undefined) return 0;
  if (candidate.progressive.pictureRank === 0) return -1;
  const seeds = candidate.seeders ?? 0;
  return seeds >= 3 ? 3 : seeds > 0 ? 2 : 1;
}

function compareProgressive(
  left: RankedProviderCandidate,
  right: RankedProviderCandidate,
) {
  return (
    viability(right) - viability(left) ||
    (right.progressive?.pictureRank ?? 0) -
      (left.progressive?.pictureRank ?? 0) ||
    (right.progressive?.audioRank ?? 0) - (left.progressive?.audioRank ?? 0)
  );
}

export function compareProviderCandidates(
  left: RankedProviderCandidate,
  right: RankedProviderCandidate,
) {
  const leftScore = left.score + candidateTierBonus(left);
  const rightScore = right.score + candidateTierBonus(right);
  return (
    compareProgressive(left, right) ||
    (left.fallbackDistanceBytes ?? -1) - (right.fallbackDistanceBytes ?? -1) ||
    right.rank - left.rank ||
    rightScore - leftScore ||
    left.priority - right.priority ||
    (right.seeders ?? -1) - (left.seeders ?? -1) ||
    left.id.localeCompare(right.id)
  );
}
