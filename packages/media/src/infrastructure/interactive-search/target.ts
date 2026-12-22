import type { Prisma } from "#generated/prisma/client.ts";
import { MediaError } from "#application/errors.ts";
import { canonicalReferences } from "#infrastructure/acquisition-identity/references.ts";
import { targetWhere } from "#infrastructure/editions/targets.ts";
import { QualityRulesSchema } from "#shared/api.ts";
import { MediaKindSchema, type QualityProfile } from "#shared/contract.ts";
import { defaultScope } from "#shared/editions/scope.ts";
import type { InteractiveSearchRequest } from "#shared/interactive-search/contract.ts";
import { EpisodeNumberingSchema } from "#shared/numbering.ts";
import {
  buildSearchQuery,
  type ResolvedSearchTarget,
} from "./evaluate-candidate.ts";
import type {
  InteractiveTargetReader,
  MediaRowWithAncestry,
} from "./target-types.ts";

function findRootSeriesId(base: {
  id: string;
  kind: string;
  parent: {
    id: string;
    kind: string;
    parent: { id: string; kind: string } | null;
  } | null;
}): string | null {
  if (base.kind === "series") return base.id;
  if (base.parent?.kind === "series") return base.parent.id;
  return base.parent?.parent?.id ?? null;
}

async function findScopedChild<T>(
  db: {
    mediaItem: {
      findFirst: (args: {
        where: Prisma.MediaItemWhereInput;
        include: { parent: { include: { parent: true } } };
      }) => PromiseLike<T | null>;
    };
  },
  rootSeriesId: string,
  seasonNum: number | null,
  input: Pick<InteractiveSearchRequest, "seasonNumber" | "episodeNumber">,
): Promise<T | null> {
  if (seasonNum !== null && input.episodeNumber !== undefined) {
    return db.mediaItem.findFirst({
      where: {
        kind: "episode",
        seasonNumber: seasonNum,
        episodeNumber: input.episodeNumber,
        OR: [
          { parentId: rootSeriesId },
          { parent: { parentId: rootSeriesId } },
        ],
      },
      include: { parent: { include: { parent: true } } },
    });
  }
  if (input.seasonNumber !== undefined && input.episodeNumber === undefined) {
    return db.mediaItem.findFirst({
      where: {
        kind: "season",
        parentId: rootSeriesId,
        seasonNumber: input.seasonNumber,
      },
      include: { parent: { include: { parent: true } } },
    });
  }
  return null;
}

export async function resolveTargetMedia<
  T extends {
    id: string;
    kind: string;
    seasonNumber: number | null;
    parent: {
      id: string;
      kind: string;
      parent: { id: string; kind: string } | null;
    } | null;
  },
>(
  db: {
    mediaItem: {
      findUnique: (args: {
        where: { id: string };
        include: { parent: { include: { parent: true } } };
      }) => PromiseLike<T | null>;
      findFirst: (args: {
        where: Prisma.MediaItemWhereInput;
        include: { parent: { include: { parent: true } } };
      }) => PromiseLike<T | null>;
    };
  },
  mediaId: string,
  input: Pick<InteractiveSearchRequest, "seasonNumber" | "episodeNumber">,
): Promise<T> {
  const base = await db.mediaItem.findUnique({
    where: { id: mediaId },
    include: { parent: { include: { parent: true } } },
  });
  if (base === null) {
    throw new MediaError("media_not_found", "Media item does not exist", 404);
  }
  const hasFilter =
    input.seasonNumber !== undefined || input.episodeNumber !== undefined;
  const rootSeriesId = hasFilter ? findRootSeriesId(base) : null;
  if (rootSeriesId === null) return base;
  const matched = await findScopedChild(
    db,
    rootSeriesId,
    input.seasonNumber ?? base.seasonNumber,
    input,
  );
  return matched ?? base;
}

async function loadProfileSnapshot(
  db: InteractiveTargetReader,
  profileRow: { id: string; version: number } | null,
): Promise<QualityProfile | null> {
  if (profileRow === null) return null;
  const snapshot = await db.qualityProfileVersion.findUnique({
    where: {
      profileId_version: {
        profileId: profileRow.id,
        version: profileRow.version,
      },
    },
  });
  if (snapshot === null) return null;
  return {
    id: snapshot.profileId,
    version: snapshot.version,
    ...QualityRulesSchema.parse(snapshot.rules),
  };
}

async function resolveProfile(
  db: InteractiveTargetReader,
  mediaId: string,
  rootKind: "movie" | "series",
): Promise<{ profile: QualityProfile | null; variant: string | null }> {
  const intent = await db.mediaIntent.findUnique({
    where: targetWhere(defaultScope(mediaId)),
    include: { profile: true },
  });
  const intentProfile = intent?.profile ?? null;
  const defaultRow =
    intentProfile === null
      ? await db.qualityProfileDefault.findUnique({
          where: { kind: rootKind },
          include: { profile: true },
        })
      : null;
  const profile = await loadProfileSnapshot(
    db,
    intentProfile ?? defaultRow?.profile ?? null,
  );
  return { profile, variant: intent?.variant ?? null };
}

function buildIdentity(
  media: MediaRowWithAncestry,
  series: { id: string; title: string; year: number | null } | null,
  root: { kind: string; tmdbId: number | null; externalIds: unknown },
): ResolvedSearchTarget["identity"] {
  const catalog = canonicalReferences(root);
  return {
    id: media.id,
    kind: MediaKindSchema.parse(media.kind),
    title: media.title,
    year: media.year,
    aliases: catalog.aliases,
    externalIds: Object.fromEntries(
      catalog.references.map((ref) => [ref.namespace, ref.value]),
    ),
    ...(series !== null && media.id !== series.id
      ? {
          seriesTitle: series.title,
          ...(series.year === null ? {} : { seriesYear: series.year }),
        }
      : {}),
    ...(media.seasonNumber === null
      ? {}
      : { seasonNumber: media.seasonNumber }),
    ...(media.episodeNumber === null
      ? {}
      : { episodeNumber: media.episodeNumber }),
  };
}

function findSeriesNode(media: MediaRowWithAncestry) {
  if (media.kind === "series") return media;
  if (media.parent?.kind === "series") return media.parent;
  return media.parent?.parent ?? null;
}

async function loadSeriesEpisodes(
  db: InteractiveTargetReader,
  seriesId: string | null,
): Promise<{
  knownEpisodes: ResolvedSearchTarget["knownEpisodes"];
  episodeRuntimes: Map<string, number | null>;
}> {
  if (seriesId === null) {
    return {
      knownEpisodes: [],
      episodeRuntimes: new Map<string, number | null>(),
    };
  }
  const episodes = await db.mediaItem.findMany({
    where: {
      kind: "episode",
      OR: [{ parentId: seriesId }, { parent: { parentId: seriesId } }],
    },
  });
  const knownEpisodes = episodes.flatMap((episode) => {
    const abs = EpisodeNumberingSchema.parse(
      episode.externalIds,
    ).absoluteNumber;
    if (episode.seasonNumber === null || episode.episodeNumber === null) {
      return [];
    }
    return [
      {
        mediaId: episode.id,
        season: episode.seasonNumber,
        episode: episode.episodeNumber,
        ...(abs === undefined ? {} : { absoluteNumber: abs }),
      },
    ];
  });
  return {
    knownEpisodes,
    episodeRuntimes: new Map(episodes.map((ep) => [ep.id, ep.runtimeMinutes])),
  };
}

async function resolveRootVariant(
  db: InteractiveTargetReader,
  rootId: string,
  mediaId: string,
  variant: string | null,
): Promise<string | null> {
  if (variant !== null || rootId === mediaId) return variant;
  const rootIntent = await db.mediaIntent.findUnique({
    where: targetWhere(defaultScope(rootId)),
    select: { variant: true },
  });
  return rootIntent?.variant ?? null;
}

function buildTargetObject(input: {
  media: MediaRowWithAncestry;
  series: ReturnType<typeof findSeriesNode>;
  root: MediaRowWithAncestry | NonNullable<ReturnType<typeof findSeriesNode>>;
  rootKind: "movie" | "series";
  knownEpisodes: ResolvedSearchTarget["knownEpisodes"];
  episodeRuntimes: ReadonlyMap<string, number | null>;
  request: InteractiveSearchRequest;
  variant: string | null;
}): ResolvedSearchTarget {
  const { media, series, root, rootKind, request } = input;
  return {
    mediaId: media.id,
    rootMediaId: root.id,
    rootKind,
    rootTmdbId: root.tmdbId,
    rootTitle: root.title,
    rootYear: root.year,
    identity: buildIdentity(media, series, root),
    runtimeMinutes: media.runtimeMinutes,
    originalLanguage:
      media.originalLanguage ?? series?.originalLanguage ?? null,
    knownEpisodes: input.knownEpisodes,
    episodeRuntimes: input.episodeRuntimes,
    query: buildSearchQuery({
      baseTitle: root.title,
      year: root.year,
      kind: media.kind,
      seasonNumber: request.seasonNumber ?? media.seasonNumber,
      episodeNumber: request.episodeNumber ?? media.episodeNumber,
      explicitQuery: request.query,
    }),
    searchKind: rootKind === "movie" ? "movie" : "tv",
    variant: input.variant,
  };
}

export async function buildInteractiveSearchTarget(
  db: InteractiveTargetReader,
  mediaId: string,
  input: InteractiveSearchRequest,
): Promise<{ target: ResolvedSearchTarget; profile: QualityProfile | null }> {
  const media = await resolveTargetMedia(db, mediaId, input);
  const series = findSeriesNode(media);
  const root = series ?? media;
  const rootKind = root.kind === "movie" ? "movie" : "series";
  const { knownEpisodes, episodeRuntimes } = await loadSeriesEpisodes(
    db,
    series?.id ?? null,
  );
  const { profile, variant } = await resolveProfile(db, media.id, rootKind);
  const rootVariant = await resolveRootVariant(db, root.id, media.id, variant);
  return {
    profile,
    target: buildTargetObject({
      media,
      series,
      root,
      rootKind,
      knownEpisodes,
      episodeRuntimes,
      request: input,
      variant: rootVariant,
    }),
  };
}
