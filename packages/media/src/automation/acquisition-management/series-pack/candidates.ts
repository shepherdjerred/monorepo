import type { MediaAutomationContext } from "#automation/context.ts";
import type { ProviderCandidate } from "#integrations/providers.ts";
import type { ReleaseAttributes, QualityProfile } from "#shared/contract.ts";
import {
  matchRelease,
  type ReleaseMatchInput,
} from "#domain/release-parser.ts";
import { chooseUpgrade } from "#domain/quality.ts";
import { selectProviderCandidate } from "#automation/provider-selection.ts";
import { parseSeriesSeasonSetV1 } from "#domain/acquisition-identity/series-season-set.ts";
import {
  persistCandidateSnapshot,
  refreshRetainedAvailability,
} from "#automation/candidate-evidence.ts";
import { assessSeriesPackV1 } from "./assessment.ts";
import { seriesPackChanged } from "#infrastructure/acquisition-identity/series-pack/catalog.ts";
import { MediaError } from "#application/errors.ts";

/** Undefined selects the literal old producer. An explicit range never falls back to old coverage. */
export async function storeSeriesPackCandidateV1(
  context: MediaAutomationContext,
  input: {
    source: ProviderCandidate;
    literal: ReleaseMatchInput;
    profile: QualityProfile;
    current: ReleaseAttributes | null;
    matchedOnly?: boolean;
    discovery?: boolean;
  },
) {
  if (input.literal.media.kind === "movie") return;
  const syntax = parseSeriesSeasonSetV1(input.source.title);
  if (syntax.status === "not_applicable") return;
  if (
    input.discovery === true &&
    (syntax.status !== "resolved" ||
      !syntax.range.seasons.includes(input.literal.media.seasonNumber ?? -1))
  )
    return null;
  const invocation = context.libraryManagement;
  if (invocation === undefined)
    throw seriesPackChanged(
      "The source producer needs its original caller-owned allowance",
    );
  context.plexBindingExecution().signal.throwIfAborted();
  // A discovery listing has its own bounded authority read. The selected pack
  // still uses the enclosing invocation's allowance for reservation and submit.
  const releaseId = await retainSeriesPackSource(context, input);
  if (syntax.status !== "resolved") return null;
  const interpreted = await assessSeriesPackV1(
    {
      ...context,
      libraryManagement: { ...invocation },
    },
    {
      releaseId,
      primaryMediaId: input.literal.media.id,
      observedSource: input.source,
    },
  ).catch((error: unknown) => {
    if (
      input.discovery === true &&
      error instanceof MediaError &&
      (error.code === "series_pack_interpretation_changed" ||
        error.code === "not_yet_aired")
    )
      return null;
    throw error;
  });
  if (interpreted === null) return null;
  if (
    input.discovery === true &&
    !(await refreshRetainedAvailability(context, releaseId, input.source))
  )
    return null;
  if (
    interpreted.value.profile.id !== input.profile.id ||
    interpreted.value.profile.version !== input.profile.version
  )
    throw seriesPackChanged(
      "Current source assessment changed its actual quality profile",
    );
  const candidate = {
    id: releaseId,
    providerId: input.source.providerId,
    title: input.source.title,
    ...interpreted.value.attributes,
  };
  if (
    input.matchedOnly === true &&
    !candidate.mediaIds.includes(input.literal.media.id)
  )
    return null;
  const selected = chooseUpgrade({
    phase: "listing",
    candidate,
    current: input.current,
    profile: input.profile,
    mediaIds: [input.literal.media.id],
  });
  context.plexBindingExecution().signal.throwIfAborted();
  const ranked = await selectProviderCandidate(context, {
    releaseId,
    mediaId: input.literal.media.id,
    mediaIds: candidate.mediaIds,
    rank: selected.evaluation.qualityRank,
    profile: input.profile,
    upgrade: selected.upgrade,
    score: selected.evaluation.score,
    seeders: input.source.seeders,
    fallbackDistanceBytes: selected.evaluation.fallbackDistanceBytes,
    progressive: selected.evaluation.progressive,
    ...(input.discovery === undefined ? {} : { discovery: input.discovery }),
  });
  if (ranked === null) return null;
  return {
    ...ranked,
    seriesPackV1: interpreted.captured,
  };
}

async function retainSeriesPackSource(
  context: MediaAutomationContext,
  input: Parameters<typeof storeSeriesPackCandidateV1>[1],
) {
  const existing = await context.db.releaseCandidate.findUnique({
    where: {
      providerId_providerReleaseId: {
        providerId: input.source.providerId,
        providerReleaseId: input.source.providerReleaseId,
      },
    },
  });
  let releaseId = existing?.id;
  if (releaseId === undefined) {
    // This is an actual legacy parse performed now, retained independently of the new interpretation.
    const literal = matchRelease(input.literal).attributes;
    const legacy = chooseUpgrade({
      phase: "listing",
      candidate: literal,
      profile: input.profile,
      current: input.current,
      mediaIds: [input.literal.media.id],
    });
    const retained = await persistCandidateSnapshot(context, {
      source: input.source,
      attributes: literal,
      evaluation: legacy.evaluation,
      searchedForMediaId: input.literal.media.id,
    });
    if (retained === null) {
      const raced = await context.db.releaseCandidate.findUniqueOrThrow({
        where: {
          providerId_providerReleaseId: {
            providerId: input.source.providerId,
            providerReleaseId: input.source.providerReleaseId,
          },
        },
      });
      releaseId = raced.id;
    } else releaseId = retained.id;
  }
  return releaseId;
}
