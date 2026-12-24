import { z } from "zod";
import type { WatchKind } from "#shared/watch-history/contract.ts";

export type ResolvedPlexGuid = {
  plexGuid: string;
  kind: WatchKind;
  tmdbId: number;
  title: string;
  year: number | null;
  posterPath: string | null;
};

export type GuidResolveHint = {
  kind?: "movie" | "series" | "episode" | undefined;
  title?: string | undefined;
  year?: number | null | undefined;
  posterPath?: string | null | undefined;
};

export type PlexGuidResolver = (
  guid: string,
  hint?: GuidResolveHint,
) => Promise<ResolvedPlexGuid | null>;

export type GuidFetcher = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type GuidIdentityRecord = {
  plexGuid: string;
  kind: string;
  tmdbId: number;
  title: string;
  year: number | null;
  posterPath: string | null;
  resolvedAt: Date;
};

export type GuidIdentityDb = {
  plexGuidIdentity: {
    findUnique: (args: {
      where: { plexGuid: string };
    }) => Promise<GuidIdentityRecord | null>;
    upsert: (args: {
      where: { plexGuid: string };
      create: {
        plexGuid: string;
        kind: string;
        tmdbId: number;
        title: string;
        year: number | null;
        posterPath: string | null;
      };
      update: {
        kind?: string;
        tmdbId?: number;
        title?: string;
        year?: number | null;
        posterPath?: string | null;
        resolvedAt?: Date;
      };
    }) => Promise<GuidIdentityRecord>;
  };
};

const DIRECT_TMDB_PATTERNS = [
  /^tmdb:\/\/(movie|show|tv|series)\/(\d+)/iu,
  /^tmdb:\/\/(\d+)/iu,
  /^com\.plexapp\.agents\.themoviedb:\/\/(\d+)(?:\/(\d+)\/(\d+))?/iu,
] as const;

const PLEX_CLOUD_PATTERN = /^plex:\/\/(movie|show|episode)\/([\w-]+)/iu;
const TMDB_POSTER_PATH = /^\/[\w.-]+\.(?:jpg|jpeg|png|webp)$/iu;

const PlexCloudMetadataItemSchema = z.object({
  type: z.string().optional(),
  title: z.string().optional(),
  grandparentTitle: z.string().optional(),
  grandparentGuid: z.string().optional(),
  year: z.number().int().optional(),
  thumb: z.string().optional(),
  Guid: z.array(z.object({ id: z.string().optional() })).optional(),
});

const PlexCloudResponseSchema = z.object({
  MediaContainer: z
    .object({
      Metadata: z.array(PlexCloudMetadataItemSchema).optional(),
    })
    .optional(),
});

type PlexCloudMetadataItem = z.infer<typeof PlexCloudMetadataItemSchema>;

function hintWatchKind(
  hintKind?: "movie" | "series" | "episode",
): WatchKind | undefined {
  if (hintKind === "movie") return "movie";
  if (hintKind === "series" || hintKind === "episode") return "series";
  return undefined;
}

/**
 * Parse direct TMDB GUIDs without making any network calls:
 * - `tmdb://1396`
 * - `tmdb://movie/603`, `tmdb://show/1396`, `tmdb://tv/1396`
 * - `com.plexapp.agents.themoviedb://1396`
 * - `com.plexapp.agents.themoviedb://1396/1/1?lang=en`
 */
export function parseDirectTmdbGuid(
  guid: string,
  fallbackKind?: "movie" | "series" | "episode",
): { kind: WatchKind; tmdbId: number } | null {
  const trimmed = guid.trim();
  const typed = DIRECT_TMDB_PATTERNS[0].exec(trimmed);
  if (typed !== null) {
    const tmdbId = Number(typed[2]);
    if (!Number.isSafeInteger(tmdbId) || tmdbId <= 0) return null;
    const rawKind = (typed[1] ?? "").toLowerCase();
    return { kind: rawKind === "movie" ? "movie" : "series", tmdbId };
  }
  const simple = DIRECT_TMDB_PATTERNS[1].exec(trimmed);
  if (simple !== null) {
    const tmdbId = Number(simple[1]);
    if (!Number.isSafeInteger(tmdbId) || tmdbId <= 0) return null;
    return { kind: hintWatchKind(fallbackKind) ?? "movie", tmdbId };
  }
  const legacy = DIRECT_TMDB_PATTERNS[2].exec(trimmed);
  if (legacy !== null) {
    const tmdbId = Number(legacy[1]);
    if (!Number.isSafeInteger(tmdbId) || tmdbId <= 0) return null;
    const hasEpisodeCoords = legacy[2] !== undefined;
    const kind = hasEpisodeCoords
      ? "series"
      : (hintWatchKind(fallbackKind) ?? "movie");
    return { kind, tmdbId };
  }
  return null;
}

export function parsePlexCloudGuid(
  guid: string,
): { plexType: "movie" | "show" | "episode"; ratingKey: string } | null {
  const match = PLEX_CLOUD_PATTERN.exec(guid.trim());
  if (match === null) return null;
  const plexType = (match[1] ?? "").toLowerCase();
  const ratingKey = match[2];
  if (
    ratingKey === undefined ||
    (plexType !== "movie" && plexType !== "show" && plexType !== "episode")
  )
    return null;
  return { plexType, ratingKey };
}

function sanitizePosterPath(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  return TMDB_POSTER_PATH.test(trimmed) ? trimmed : null;
}

function extractTmdbIdFromGuids(
  guids: readonly { id?: string | undefined }[] | undefined,
): number | null {
  if (guids === undefined) return null;
  for (const entry of guids) {
    if (typeof entry.id !== "string") continue;
    const parsed = parseDirectTmdbGuid(entry.id);
    if (parsed !== null) return parsed.tmdbId;
  }
  return null;
}

export type PlexTokenProvider =
  | string
  | null
  | (() => Promise<string | null>)
  | undefined;

async function resolvePlexToken(
  provider: PlexTokenProvider,
): Promise<string | null> {
  if (typeof provider === "function") return await provider();
  return provider ?? null;
}

async function fetchPlexCloudMetadata(
  ratingKey: string,
  options: { plexToken?: PlexTokenProvider; fetcher: GuidFetcher },
): Promise<PlexCloudMetadataItem | null> {
  const headers: Record<string, string> = { Accept: "application/json" };
  const token = await resolvePlexToken(options.plexToken);
  if (token !== null && token !== "") {
    headers["X-Plex-Token"] = token;
  }
  const url = `https://metadata.provider.plex.tv/library/metadata/${encodeURIComponent(ratingKey)}`;
  const response = await options.fetcher(url, { headers });
  if (!response.ok) return null;
  const parsed = PlexCloudResponseSchema.safeParse(await response.json());
  if (!parsed.success) return null;
  return parsed.data.MediaContainer?.Metadata?.[0] ?? null;
}

async function persistIdentity(
  db: GuidIdentityDb,
  identity: ResolvedPlexGuid,
): Promise<ResolvedPlexGuid> {
  const saved = await db.plexGuidIdentity.upsert({
    where: { plexGuid: identity.plexGuid },
    create: {
      plexGuid: identity.plexGuid,
      kind: identity.kind,
      tmdbId: identity.tmdbId,
      title: identity.title,
      year: identity.year,
      posterPath: identity.posterPath,
    },
    update: {
      kind: identity.kind,
      tmdbId: identity.tmdbId,
      ...(identity.title === "" ? {} : { title: identity.title }),
      ...(identity.year === null ? {} : { year: identity.year }),
      ...(identity.posterPath === null
        ? {}
        : { posterPath: identity.posterPath }),
      resolvedAt: new Date(),
    },
  });
  return {
    plexGuid: saved.plexGuid,
    kind: saved.kind === "series" ? "series" : "movie",
    tmdbId: saved.tmdbId,
    title: saved.title,
    year: saved.year,
    posterPath: saved.posterPath,
  };
}

export function createPlexGuidResolver(
  db: GuidIdentityDb,
  options: {
    plexToken?: PlexTokenProvider;
    fetcher?: GuidFetcher | undefined;
    fetchTmdbPoster?:
      | ((kind: WatchKind, tmdbId: number) => Promise<string | null>)
      | undefined;
  } = {},
): PlexGuidResolver {
  const cache = new Map<string, ResolvedPlexGuid | null>();
  const fetcher: GuidFetcher = options.fetcher ?? globalThis.fetch;

  async function resolvePoster(
    kind: WatchKind,
    tmdbId: number,
    candidate?: string | null,
  ): Promise<string | null> {
    const clean = sanitizePosterPath(candidate);
    if (clean !== null) return clean;
    if (options.fetchTmdbPoster === undefined) return null;
    try {
      return sanitizePosterPath(await options.fetchTmdbPoster(kind, tmdbId));
    } catch {
      return null;
    }
  }

  async function resolveDirectCloud(
    guid: string,
    plexType: "movie" | "show" | "episode",
    metadata: PlexCloudMetadataItem,
    hint?: GuidResolveHint,
  ): Promise<ResolvedPlexGuid | null> {
    const tmdbId = extractTmdbIdFromGuids(metadata.Guid);
    if (tmdbId === null) return null;
    const kind: WatchKind = plexType === "movie" ? "movie" : "series";
    const metaTitle =
      plexType === "episode" ? metadata.grandparentTitle : metadata.title;
    const posterPath = await resolvePoster(
      kind,
      tmdbId,
      hint?.posterPath ?? metadata.thumb,
    );
    return persistIdentity(db, {
      plexGuid: guid,
      kind,
      tmdbId,
      title: metaTitle ?? hint?.title ?? "",
      year: metadata.year ?? hint?.year ?? null,
      posterPath,
    });
  }

  async function resolveCloud(
    guid: string,
    parsed: { plexType: "movie" | "show" | "episode"; ratingKey: string },
    hint?: GuidResolveHint,
  ): Promise<ResolvedPlexGuid | null> {
    const metadata = await fetchPlexCloudMetadata(parsed.ratingKey, {
      plexToken: options.plexToken,
      fetcher,
    });
    if (metadata === null) return null;
    if (parsed.plexType === "episode") {
      const parentGuid = metadata.grandparentGuid;
      if (
        parentGuid !== undefined &&
        parentGuid !== "" &&
        parentGuid !== guid
      ) {
        const parent = await resolveGuid(parentGuid, {
          kind: "series",
          title: metadata.grandparentTitle ?? hint?.title,
          year: hint?.year,
          posterPath: hint?.posterPath,
        });
        return parent === null
          ? null
          : persistIdentity(db, { ...parent, plexGuid: guid });
      }
    }
    return resolveDirectCloud(guid, parsed.plexType, metadata, hint);
  }

  async function resolveGuid(
    rawGuid: string,
    hint?: GuidResolveHint,
  ): Promise<ResolvedPlexGuid | null> {
    const guid = rawGuid.trim();
    if (guid === "") return null;
    if (cache.has(guid)) return cache.get(guid) ?? null;

    const stored = await db.plexGuidIdentity.findUnique({
      where: { plexGuid: guid },
    });
    if (stored !== null) {
      const resolved: ResolvedPlexGuid = {
        plexGuid: stored.plexGuid,
        kind: stored.kind === "series" ? "series" : "movie",
        tmdbId: stored.tmdbId,
        title: stored.title,
        year: stored.year,
        posterPath: stored.posterPath,
      };
      cache.set(guid, resolved);
      return resolved;
    }

    const direct = parseDirectTmdbGuid(guid, hint?.kind);
    if (direct !== null) {
      const posterPath = await resolvePoster(
        direct.kind,
        direct.tmdbId,
        hint?.posterPath,
      );
      const saved = await persistIdentity(db, {
        plexGuid: guid,
        kind: direct.kind,
        tmdbId: direct.tmdbId,
        title: hint?.title ?? "",
        year: hint?.year ?? null,
        posterPath,
      });
      cache.set(guid, saved);
      return saved;
    }

    const cloud = parsePlexCloudGuid(guid);
    const resolved =
      cloud === null ? null : await resolveCloud(guid, cloud, hint);
    cache.set(guid, resolved);
    return resolved;
  }

  return resolveGuid;
}
