import {
  collectResolvedEvidence,
  prepareResolvedEvidence,
} from "#automation/resolved-evidence/runtime-evidence.ts";
import { compareProviderCandidates } from "#domain/provider-selection.ts";
import {
  defaultProviderPriority,
  providerDisplayName,
  providerTier,
} from "#domain/provider-tier.ts";
import { evaluateRelease } from "#domain/quality.ts";
import { matchRelease } from "#domain/release-parser.ts";
import type { ProviderCandidate } from "#integrations/providers.ts";
import type { QualityProfile, ReleaseAttributes } from "#shared/contract.ts";
import type {
  InteractiveReleaseCandidate,
  VariantMatch,
} from "#shared/interactive-search/contract.ts";
import type { ReleaseEvaluation } from "#domain/release-evaluation.ts";

export type ResolvedSearchTarget = {
  mediaId: string;
  rootMediaId: string;
  rootKind: "movie" | "series";
  rootTmdbId: number | null;
  rootTitle: string;
  rootYear: number | null;
  identity: Parameters<typeof matchRelease>[0]["media"];
  runtimeMinutes: number | null;
  originalLanguage: string | null;
  knownEpisodes: NonNullable<
    Parameters<typeof matchRelease>[0]["knownEpisodes"]
  >;
  episodeRuntimes: ReadonlyMap<string, number | null>;
  query: string;
  searchKind: "movie" | "tv";
  variant: string | null;
};

export type EvaluatedInteractiveItem = {
  candidate: InteractiveReleaseCandidate;
  attributes: ReleaseAttributes;
  evaluation: ReleaseEvaluation;
  priority: number;
};

function packRuntime(
  runtimes: ReadonlyMap<string, number | null>,
  coverage: readonly string[],
): number | null {
  if (coverage.length === 0) return null;
  let sum = 0;
  for (const id of coverage) {
    const runtime = runtimes.get(id);
    if (runtime === null || runtime === undefined) return null;
    sum += runtime;
  }
  return sum;
}

export function buildSearchQuery(input: {
  baseTitle: string;
  year: number | null;
  kind: string;
  seasonNumber: number | null | undefined;
  episodeNumber: number | null | undefined;
  explicitQuery: string | undefined;
}): string {
  if (input.explicitQuery !== undefined) return input.explicitQuery;
  if (input.kind === "movie") {
    return input.year === null
      ? input.baseTitle
      : `${input.baseTitle} ${String(input.year)}`;
  }
  if (input.seasonNumber !== null && input.seasonNumber !== undefined) {
    const season = String(input.seasonNumber).padStart(2, "0");
    if (input.episodeNumber !== null && input.episodeNumber !== undefined) {
      const episode = String(input.episodeNumber).padStart(2, "0");
      return `${input.baseTitle} S${season}E${episode}`;
    }
    return `${input.baseTitle} S${season}`;
  }
  return input.baseTitle;
}

async function attachResolvedEvidence(input: {
  id: string;
  source: ProviderCandidate;
  target: ResolvedSearchTarget;
  profile: QualityProfile | null;
  attributes: ReleaseAttributes;
}): Promise<void> {
  if (input.profile?.resolved === undefined) return;
  const { attributes, target, source, id } = input;
  const runtimeMinutes =
    attributes.mediaIds.length === 1
      ? target.runtimeMinutes
      : packRuntime(target.episodeRuntimes, attributes.mediaIds);
  const audioLanguages =
    attributes.audioLanguages.length > 0
      ? [...attributes.audioLanguages]
      : null;
  attributes.resolvedEvidence = await collectResolvedEvidence(
    input.profile.resolved,
    prepareResolvedEvidence(input.profile.resolved, {
      id,
      title: source.title,
      identityConfirmed: attributes.identityConfidence === "exact",
      sizeBytes: source.sizeBytes,
      runtimeMinutes,
      originalLanguage: target.originalLanguage,
      audioLanguages,
      specialEpisode: target.identity.seasonNumber === 0,
    }),
  );
}

export async function evaluateInteractiveCandidate(input: {
  source: ProviderCandidate;
  target: ResolvedSearchTarget;
  profile: QualityProfile | null;
  priority: number;
  variantMatch: VariantMatch | null;
  candidateId?: string;
}): Promise<EvaluatedInteractiveItem> {
  const id = input.candidateId ?? crypto.randomUUID();
  const refKind = input.target.searchKind === "movie" ? "movie" : "series";
  const parsed = matchRelease({
    id,
    providerId: input.source.providerId,
    title: input.source.title,
    sizeBytes: input.source.sizeBytes,
    media: input.target.identity,
    knownEpisodes: input.target.knownEpisodes,
    externalIds: Object.fromEntries(
      (input.source.references ?? [])
        .filter((reference) => reference.kind === refKind)
        .map((reference) => [reference.namespace, reference.value]),
    ),
  });
  const attributes = parsed.attributes;
  await attachResolvedEvidence({
    id,
    source: input.source,
    target: input.target,
    profile: input.profile,
    attributes,
  });
  const evaluation: ReleaseEvaluation =
    input.profile === null
      ? {
          accepted: true,
          reasons: [],
          qualityRank: 0,
          score: 0,
          matchedFormats: [],
        }
      : evaluateRelease(
          attributes,
          input.profile,
          [input.target.mediaId],
          "listing",
        );
  const rejectionReasons = [...evaluation.reasons];
  if (input.variantMatch !== null && !input.variantMatch.matched) {
    rejectionReasons.push("variant_mismatch");
  }
  const rejected = !evaluation.accepted || rejectionReasons.length > 0;
  const tier = providerTier(input.source.providerId);
  const name = providerDisplayName(input.source.providerId);
  return {
    attributes,
    evaluation,
    priority: input.priority,
    candidate: {
      candidateId: id,
      title: input.source.title,
      tracker: name,
      providerId: input.source.providerId,
      providerName: name,
      providerTier: tier,
      quality: attributes.quality,
      qualityRank: evaluation.qualityRank,
      sizeBytes: input.source.sizeBytes,
      seeders: input.source.seeders,
      leechers: input.source.leechers ?? null,
      publishDate: input.source.publishDate ?? null,
      infoHash: input.source.infoHash || null,
      downloadUrl: input.source.download.value,
      trashScore: evaluation.score,
      matchedFormats: evaluation.matchedFormats ?? [],
      rejected,
      rejectionReasons,
      ...(input.variantMatch === null
        ? { variantMatch: null }
        : { variantMatch: input.variantMatch }),
    },
  };
}

export function sortInteractiveResults(
  items: readonly EvaluatedInteractiveItem[],
): InteractiveReleaseCandidate[] {
  return [...items]
    .sort((left, right) => {
      if (left.candidate.rejected !== right.candidate.rejected) {
        return left.candidate.rejected ? 1 : -1;
      }
      return compareProviderCandidates(
        {
          id: left.candidate.candidateId,
          providerId: left.candidate.providerId,
          providerTier: left.candidate.providerTier,
          rank: left.candidate.qualityRank,
          score: left.candidate.trashScore,
          priority:
            left.priority || defaultProviderPriority(left.candidate.providerId),
          seeders: left.candidate.seeders,
        },
        {
          id: right.candidate.candidateId,
          providerId: right.candidate.providerId,
          providerTier: right.candidate.providerTier,
          rank: right.candidate.qualityRank,
          score: right.candidate.trashScore,
          priority:
            right.priority ||
            defaultProviderPriority(right.candidate.providerId),
          seeders: right.candidate.seeders,
        },
      );
    })
    .map((item) => item.candidate);
}
