import {
  prepareResolvedEvidence,
  collectResolvedEvidence,
} from "#automation/resolved-evidence/runtime-evidence.ts";
import type { QualityProfile } from "#shared/contract.ts";
import type { MediaAutomationContext } from "#automation/context.ts";
import type { matchRelease } from "#domain/release-parser.ts";
import { EpisodeNumberingSchema } from "#shared/numbering.ts";
import {
  canonicalReferences,
  seriesReleaseIdentity,
} from "#infrastructure/acquisition-identity/references.ts";
import type { ProviderCandidate } from "#integrations/providers.ts";

function buildKnownEpisodes(
  episodes: {
    id: string;
    seasonNumber: number | null;
    episodeNumber: number | null;
    externalIds: unknown;
  }[],
) {
  return episodes.flatMap((episode) => {
    const absoluteNumber = EpisodeNumberingSchema.parse(
      episode.externalIds,
    ).absoluteNumber;
    if (episode.seasonNumber === null || episode.episodeNumber === null)
      return [];
    return [
      {
        mediaId: episode.id,
        season: episode.seasonNumber,
        episode: episode.episodeNumber,
        ...(absoluteNumber === undefined ? {} : { absoluteNumber }),
      },
    ];
  });
}

function buildTargetIdentity(
  media: {
    id: string;
    kind: Parameters<typeof matchRelease>[0]["media"]["kind"];
    title: string;
    year: number | null;
    tmdbId: number | null;
    externalIds: unknown;
    seasonNumber: number | null;
    episodeNumber: number | null;
  },
  series: {
    kind: string;
    title: string;
    titleDistinct: boolean | null;
    year: number | null;
    tmdbId: number | null;
    externalIds: unknown;
  } | null,
) {
  const identity: Parameters<typeof matchRelease>[0]["media"] = {
    id: media.id,
    kind: media.kind,
    title: media.title,
    year: media.year,
  };
  applyCatalogIdentity(identity, series ?? media);
  if (series !== null) {
    Object.assign(identity, seriesReleaseIdentity(series));
  }
  if (media.seasonNumber !== null) identity.seasonNumber = media.seasonNumber;
  if (media.episodeNumber !== null)
    identity.episodeNumber = media.episodeNumber;
  return identity;
}

export async function searchTarget(
  context: MediaAutomationContext,
  mediaId: string,
) {
  const media = await context.db.mediaItem.findUniqueOrThrow({
    where: { id: mediaId },
    include: { parent: { include: { parent: true } } },
  });
  const series =
    media.kind === "episode"
      ? media.parent?.kind === "series"
        ? media.parent
        : (media.parent?.parent ?? null)
      : null;
  const episodes =
    series === null
      ? []
      : await context.db.mediaItem.findMany({
          where: {
            kind: "episode",
            OR: [{ parentId: series.id }, { parent: { parentId: series.id } }],
          },
        });
  return {
    identity: buildTargetIdentity(media, series),
    runtimeMinutes: media.runtimeMinutes,
    originalLanguage:
      media.originalLanguage ?? series?.originalLanguage ?? null,
    knownEpisodes: buildKnownEpisodes(episodes),
    episodeRuntimes: new Map(
      episodes.map((episode) => [episode.id, episode.runtimeMinutes]),
    ),
    query: series?.title ?? media.title,
    kind: media.kind === "movie" ? ("movie" as const) : ("tv" as const),
  };
}

export function packRuntime(
  runtimes: ReadonlyMap<string, number | null>,
  coverage: readonly string[],
) {
  if (coverage.length === 0) return null;
  const values = coverage.map((id) => runtimes.get(id));
  return values.some((value) => value == null)
    ? null
    : values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
}

export function hasReferenceMismatch(
  references: NonNullable<ProviderCandidate["references"]>,
  targetKind: "movie" | "tv",
): boolean {
  const expected = targetKind === "movie" ? "movie" : "series";
  return references.some(
    (reference) =>
      reference.kind !== expected ||
      references.some(
        (other) =>
          other.namespace === reference.namespace &&
          other.value !== reference.value,
      ),
  );
}

export async function maybeAttachResolvedEvidence(input: {
  id: string;
  candidate: ProviderCandidate;
  attributes: ReturnType<typeof matchRelease>["attributes"];
  target: Awaited<ReturnType<typeof searchTarget>>;
  profile: QualityProfile;
}) {
  const { id, candidate, attributes, target, profile } = input;
  if (profile.resolved === undefined) return;
  attributes.resolvedEvidence = await collectResolvedEvidence(
    profile.resolved,
    prepareResolvedEvidence(profile.resolved, {
      id,
      title: candidate.title,
      identityConfirmed: attributes.identityConfidence === "exact",
      sizeBytes: candidate.sizeBytes,
      // Pack runtime is the sum of known episodes, never the requested leaf's duration.
      runtimeMinutes:
        attributes.mediaIds.length === 1
          ? target.runtimeMinutes
          : packRuntime(target.episodeRuntimes, attributes.mediaIds),
      originalLanguage: target.originalLanguage,
      audioLanguages:
        attributes.audioLanguages.length > 0
          ? [...attributes.audioLanguages]
          : null,
      specialEpisode: target.identity.seasonNumber === 0,
    }),
  );
}

function applyCatalogIdentity(
  identity: Parameters<typeof matchRelease>[0]["media"],
  catalogRoot: { kind: string; tmdbId: number | null; externalIds: unknown },
) {
  const catalog = canonicalReferences(catalogRoot);
  identity.aliases = catalog.aliases;
  identity.externalIds = Object.fromEntries(
    catalog.references.map((reference) => [
      reference.namespace,
      reference.value,
    ]),
  );
}
