import { defaultScope } from "#shared/editions/scope.ts";
import { targetWhere } from "#infrastructure/editions/targets.ts";
import type { MediaAutomationContext } from "./context.ts";
import { QualityRulesSchema } from "#shared/api.ts";
import type { QualityProfile, ReleaseAttributes } from "#shared/contract.ts";
import { matchRelease } from "#domain/release-parser.ts";
import { chooseUpgrade } from "#domain/quality.ts";
import { compareProviderCandidates } from "#domain/provider-selection.ts";
import { sortProvidersByPriority } from "#domain/provider-tier.ts";
import { selectProviderCandidate } from "./provider-selection.ts";
import { ProviderIdSchema } from "./providers.ts";
import { isProgressiveQualityProfile } from "#domain/progressive-quality.ts";
import type { MediaReconcileOperation } from "#shared/automation.ts";
import { searchEpisodeProviders } from "./provider-search/episode-search.ts";
import { heldTransferHashes } from "./transfer-recovery/reservation.ts";
import type { ProviderCandidate } from "#integrations/providers.ts";
import {
  VARIANT_MISMATCH_EVALUATION,
  candidateMatchesIntentVariant,
  isUpgradeLocked,
  markCandidateVariantMismatch,
  resolveIntentVariantScope,
  searchAndFilterProviderCandidates,
  type IntentVariantScope,
  type UpgradeLockReader,
} from "./variants/acquisition-filter.ts";
import { currentRelease } from "./acquisition-management/current-quality.ts";
import { persistCandidateSnapshot } from "./candidate-evidence.ts";
import { storeSeriesPackCandidateV1 } from "./acquisition-management/series-pack/candidates.ts";
import { previewDefaultEdition } from "#infrastructure/editions/acquisition.ts";
import {
  hasReferenceMismatch,
  maybeAttachResolvedEvidence,
  searchTarget,
} from "./acquisition-management/candidate-target.ts";

export async function loadProfile(
  db: MediaAutomationContext["db"],
  mediaId: string,
): Promise<QualityProfile | null> {
  const intent = await db.mediaIntent.findUniqueOrThrow({
    where: targetWhere(defaultScope(mediaId)),
    include: { profile: true },
  });
  if (intent.profile === null) return null;
  const snapshot = await db.qualityProfileVersion.findUniqueOrThrow({
    where: {
      profileId_version: {
        profileId: intent.profile.id,
        version: intent.profile.version,
      },
    },
  });
  return {
    id: snapshot.profileId,
    version: snapshot.version,
    ...QualityRulesSchema.parse(snapshot.rules),
  };
}

async function trySeriesPackCandidate(
  context: MediaAutomationContext,
  candidate: ProviderCandidate,
  literal: Parameters<typeof storeSeriesPackCandidateV1>[1]["literal"],
  policy: {
    profile: QualityProfile;
    current: ReleaseAttributes | null;
    matchedOnly?: boolean;
    discovery?: boolean;
    variantScope?: IntentVariantScope | null;
  },
) {
  if (context.libraryManagement === undefined) return;
  const derived = await storeSeriesPackCandidateV1(context, {
    source: candidate,
    literal,
    ...policy,
  });
  if (derived === undefined || derived === null) return derived;
  const matched = await candidateMatchesIntentVariant({
    db: context.db,
    decisionClient: context.variantDecisions,
    scope: policy.variantScope ?? null,
    candidate,
  });
  if (matched) return derived;
  if (policy.discovery === true)
    await markCandidateVariantMismatch(context.db, derived.id);
  return null;
}

async function rejectOnVariantMismatch(
  context: MediaAutomationContext,
  candidate: ProviderCandidate,
  attributes: ReturnType<typeof matchRelease>["attributes"],
  input: {
    mediaId: string;
    scope: IntentVariantScope | null;
    discovery: boolean;
  },
): Promise<boolean> {
  const matched = await candidateMatchesIntentVariant({
    db: context.db,
    decisionClient: context.variantDecisions,
    scope: input.scope,
    candidate,
  });
  if (matched) return false;
  if (input.discovery) {
    await persistCandidateSnapshot(context, {
      source: candidate,
      attributes,
      evaluation: {
        ...VARIANT_MISMATCH_EVALUATION,
        matchedFormats: [],
        reasons: [...VARIANT_MISMATCH_EVALUATION.reasons],
      },
      searchedForMediaId: input.mediaId,
    });
  }
  return true;
}

async function storeCandidate(
  context: MediaAutomationContext,
  candidate: ProviderCandidate,
  target: Awaited<ReturnType<typeof searchTarget>>,
  policy: {
    profile: QualityProfile;
    current: ReleaseAttributes | null;
    matchedOnly?: boolean;
    discovery?: boolean;
    variantScope?: IntentVariantScope | null;
  },
) {
  const id = crypto.randomUUID();
  const literal = {
    id,
    providerId: candidate.providerId,
    title: candidate.title,
    sizeBytes: candidate.sizeBytes,
    media: target.identity,
    knownEpisodes: target.knownEpisodes,
    externalIds: Object.fromEntries(
      (candidate.references ?? [])
        .filter(
          (reference) =>
            reference.kind === (target.kind === "movie" ? "movie" : "series"),
        )
        .map((reference) => [reference.namespace, reference.value]),
    ),
  };
  const derived = await trySeriesPackCandidate(
    context,
    candidate,
    literal,
    policy,
  );
  if (derived !== undefined) return derived;
  const attributes = matchRelease(literal).attributes;
  if (hasReferenceMismatch(candidate.references ?? [], target.kind))
    attributes.identityConfidence = "mismatch";
  if (
    policy.matchedOnly === true &&
    (attributes.identityConfidence !== "exact" ||
      !attributes.mediaIds.includes(target.identity.id))
  )
    return null;
  if (
    await rejectOnVariantMismatch(context, candidate, attributes, {
      mediaId: target.identity.id,
      scope: policy.variantScope ?? null,
      discovery: policy.discovery === true,
    })
  )
    return null;
  await maybeAttachResolvedEvidence({
    id,
    candidate,
    attributes,
    target,
    profile: policy.profile,
  });
  const evaluation = chooseUpgrade({
    phase: "listing",
    candidate: attributes,
    ...policy,
    mediaIds: [target.identity.id],
  });
  const stored = await persistCandidateSnapshot(context, {
    source: candidate,
    attributes,
    evaluation: evaluation.evaluation,
    searchedForMediaId: target.identity.id,
  });
  if (stored === null) return null;
  const edition = await previewDefaultEdition(context.db, {
    releaseId: stored.id,
    mediaIds:
      stored.mediaIds.length === 0 ? [target.identity.id] : stored.mediaIds,
  });
  if (!edition.accepted) return null;
  const authoritative = chooseUpgrade({
    phase: "listing",
    candidate: stored,
    ...policy,
    mediaIds: [target.identity.id],
  });
  return selectProviderCandidate(context, {
    releaseId: stored.id,
    mediaId: target.identity.id,
    profile: policy.profile,
    rank: authoritative.evaluation.qualityRank,
    upgrade: authoritative.upgrade,
    score: authoritative.evaluation.score,
    seeders: candidate.seeders,
    fallbackDistanceBytes: authoritative.evaluation.fallbackDistanceBytes,
    progressive: authoritative.evaluation.progressive,
    ...(policy.discovery === undefined ? {} : { discovery: policy.discovery }),
  });
}
export async function assessFeedCandidateWithGuard<T>(
  deps: { db: UpgradeLockReader; assess: () => Promise<T | null> },
  mediaId: string,
): Promise<T | null> {
  return (await isUpgradeLocked(deps.db, mediaId)) ? null : deps.assess();
}

/** A broad feed must prove canonical coverage before retaining a target-specific interpretation. */
export async function assessDefaultFeedCandidate(
  context: MediaAutomationContext,
  mediaId: string,
  source: ProviderCandidate,
) {
  return assessFeedCandidateWithGuard(
    {
      db: context.db,
      assess: async () => {
        const profile = await loadProfile(context.db, mediaId);
        if (profile === null) return null;
        const [target, variantScope] = await Promise.all([
          searchTarget(context, mediaId),
          resolveIntentVariantScope(context.db, mediaId),
        ]);
        const selected = await storeCandidate(context, source, target, {
          profile,
          current: await currentRelease(context, mediaId),
          matchedOnly: true,
          variantScope,
        });
        return selected === null
          ? null
          : {
              ...selected,
              profileId: profile.id,
              profileVersion: profile.version,
            };
      },
    },
    mediaId,
  );
}

export async function searchCandidates(
  context: MediaAutomationContext,
  mediaId: string,
  profile: QualityProfile,
  discovery?: {
    operation: MediaReconcileOperation;
    feedSourceId?: string | undefined;
  },
): Promise<string[]> {
  const target = await searchTarget(context, mediaId);
  const providers = sortProvidersByPriority(
    await context.db.mediaProvider.findMany({
      where: { enabled: true, id: { in: ProviderIdSchema.options } },
      orderBy: { id: "asc" },
    }),
  );
  const accepted: Awaited<ReturnType<typeof selectProviderCandidate>>[] = [];
  const current = await currentRelease(context, mediaId);
  const held = await heldTransferHashes(context.db, defaultScope(mediaId));
  if (discovery !== undefined && isProgressiveQualityProfile(profile)) {
    const variantScope = await resolveIntentVariantScope(context.db, mediaId);
    return searchEpisodeProviders({
      context,
      ...discovery,
      providers,
      criteria: {
        held: [...held].sort(),
        identity: target.identity,
        profile,
        currentId: current?.id ?? null,
        variant: variantScope?.normalizedVariant ?? null,
      },
      search: { query: target.query, kind: target.kind },
      assertAuthority: () => Promise.resolve(),
      assess: async (candidate) => {
        if (held.has(candidate.infoHash.toLowerCase())) return null;
        const ranked = await storeCandidate(context, candidate, target, {
          current,
          profile,
          discovery: true,
          matchedOnly: true,
          variantScope,
        });
        return ranked === null
          ? null
          : {
              candidate: {
                releaseId: ranked.id,
                rank: ranked.rank,
                score: ranked.score,
                priority: ranked.priority,
                seeders: candidate.seeders,
                ...(ranked.progressive === undefined
                  ? {}
                  : { progressive: ranked.progressive }),
                ...(ranked.fallbackDistanceBytes === undefined
                  ? {}
                  : { fallbackDistanceBytes: ranked.fallbackDistanceBytes }),
              },
              eligibleAt: ranked.eligibleAt,
            };
      },
    });
  }
  const candidates = await searchAndFilterProviderCandidates({
    db: context.db,
    providers: context.providers,
    decisionClient: context.variantDecisions,
    providerIds: providers.map((provider) => provider.id),
    mediaId,
    query: target.query,
    kind: target.kind,
    held,
  });
  for (const candidate of candidates) {
    const stored = await storeCandidate(context, candidate, target, {
      current,
      profile,
    });
    if (stored !== null) accepted.push(stored);
  }
  return accepted
    .filter((candidate) => candidate !== null)
    .sort(compareProviderCandidates)
    .map((candidate) => candidate.id);
}
