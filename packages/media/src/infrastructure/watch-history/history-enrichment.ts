import type { Prisma } from "#generated/prisma/client.ts";
import type { Database } from "#infrastructure/database.ts";
import type { MediaReference } from "#shared/household/media-reference.ts";
import type {
  HistoryCatalogRef,
  WatchKind,
} from "#shared/watch-history/contract.ts";

export type ResolvedHistoryMeta = {
  posterPath: string | null;
  href: string | null;
  catalog: HistoryCatalogRef | null;
};

type GuidEntry = {
  guid: string | null;
  seriesGuid: string | null;
  kind: "movie" | "episode";
  title: string;
  seriesTitle: string | null;
};

function catalogHref(kind: WatchKind, tmdbId: number): string {
  return `/catalog/${kind}/${String(tmdbId)}`;
}

function mediaHref(mediaId: string): string {
  return `/media/${encodeURIComponent(mediaId)}`;
}

function titleKey(kind: WatchKind, title: string): string {
  return `${kind}:${title.trim().toLowerCase()}`;
}

async function loadGuidMap(db: Database, guids: readonly string[]) {
  const unique = [...new Set(guids.filter((g) => g !== ""))];
  if (unique.length === 0)
    return new Map<
      string,
      { kind: WatchKind; tmdbId: number; posterPath: string | null }
    >();
  const rows = await db.plexGuidIdentity.findMany({
    where: { plexGuid: { in: unique } },
    select: { plexGuid: true, kind: true, tmdbId: true, posterPath: true },
  });
  return new Map(
    rows.map((row) => {
      const kind: WatchKind = row.kind === "series" ? "series" : "movie";
      return [
        row.plexGuid,
        { kind, tmdbId: row.tmdbId, posterPath: row.posterPath },
      ];
    }),
  );
}

async function loadMediaLookup(
  db: Database,
  refs: readonly { kind: WatchKind; tmdbId: number }[],
  titles: readonly string[],
) {
  const movieIds = [
    ...new Set(refs.filter((r) => r.kind === "movie").map((r) => r.tmdbId)),
  ];
  const seriesIds = [
    ...new Set(refs.filter((r) => r.kind === "series").map((r) => r.tmdbId)),
  ];
  const uniqueTitles = [...new Set(titles.filter((t) => t.trim() !== ""))];
  const filters: Prisma.MediaItemWhereInput[] = [];
  if (movieIds.length > 0)
    filters.push({ kind: "movie", tmdbId: { in: movieIds } });
  if (seriesIds.length > 0)
    filters.push({ kind: "series", tmdbId: { in: seriesIds } });
  if (uniqueTitles.length > 0) {
    filters.push({
      kind: { in: ["movie", "series"] },
      title: { in: uniqueTitles },
    });
  }
  const byTmdb = new Map<string, { id: string; posterPath: string | null }>();
  const byTitle = new Map<
    string,
    {
      id: string;
      kind: WatchKind;
      tmdbId: number | null;
      posterPath: string | null;
    }
  >();
  if (filters.length === 0) return { byTmdb, byTitle };

  const rows = await db.mediaItem.findMany({
    where: { OR: filters, availability: { not: "removed" } },
    select: {
      id: true,
      kind: true,
      tmdbId: true,
      title: true,
      posterPath: true,
    },
  });
  for (const row of rows) {
    if (row.kind !== "movie" && row.kind !== "series") continue;
    if (row.tmdbId !== null) {
      byTmdb.set(`${row.kind}:${String(row.tmdbId)}`, {
        id: row.id,
        posterPath: row.posterPath,
      });
    }
    byTitle.set(titleKey(row.kind, row.title), {
      id: row.id,
      kind: row.kind,
      tmdbId: row.tmdbId,
      posterPath: row.posterPath,
    });
  }
  return { byTmdb, byTitle };
}

async function loadSummaryByTitle(db: Database, titles: readonly string[]) {
  const uniqueTitles = [...new Set(titles.filter((t) => t.trim() !== ""))];
  const byTitle = new Map<
    string,
    { kind: WatchKind; tmdbId: number; posterPath: string | null }
  >();
  if (uniqueTitles.length === 0) return byTitle;
  const rows = await db.userWatchSummary.findMany({
    where: { title: { in: uniqueTitles } },
    select: { kind: true, tmdbId: true, title: true, posterPath: true },
    take: 500,
  });
  for (const row of rows) {
    if (row.kind !== "movie" && row.kind !== "series") continue;
    byTitle.set(titleKey(row.kind, row.title), {
      kind: row.kind,
      tmdbId: row.tmdbId,
      posterPath: row.posterPath,
    });
  }
  return byTitle;
}

function lookupGuidIdentity(
  guidMap: ReadonlyMap<
    string,
    { kind: WatchKind; tmdbId: number; posterPath: string | null }
  >,
  guid: string | null,
) {
  return guid !== null && guid !== "" ? guidMap.get(guid) : undefined;
}

function resolveSinglePlexView(
  view: GuidEntry,
  guidMap: ReadonlyMap<
    string,
    { kind: WatchKind; tmdbId: number; posterPath: string | null }
  >,
  mediaLookup: Awaited<ReturnType<typeof loadMediaLookup>>,
  summaryByTitle: Awaited<ReturnType<typeof loadSummaryByTitle>>,
): ResolvedHistoryMeta {
  const watchKind: WatchKind = view.kind === "movie" ? "movie" : "series";
  const name =
    view.kind === "episode" ? (view.seriesTitle ?? view.title) : view.title;
  const identity =
    lookupGuidIdentity(guidMap, view.seriesGuid) ??
    lookupGuidIdentity(guidMap, view.guid) ??
    summaryByTitle.get(titleKey(watchKind, name));

  if (identity !== undefined) {
    const library = mediaLookup.byTmdb.get(
      `${identity.kind}:${String(identity.tmdbId)}`,
    );
    return {
      posterPath: library?.posterPath ?? identity.posterPath,
      href:
        library === undefined
          ? catalogHref(identity.kind, identity.tmdbId)
          : mediaHref(library.id),
      catalog: { kind: identity.kind, tmdbId: identity.tmdbId },
    };
  }

  const byName = mediaLookup.byTitle.get(titleKey(watchKind, name));
  if (byName === undefined) {
    return { posterPath: null, href: null, catalog: null };
  }
  return {
    posterPath: byName.posterPath,
    href: mediaHref(byName.id),
    catalog:
      byName.tmdbId === null
        ? null
        : { kind: byName.kind, tmdbId: byName.tmdbId },
  };
}

/**
 * Resolves poster thumbnails and clickable links (`/media/:id` when in library,
 * `/catalog/:kind/:tmdbId` when off-disk) for `PlexHistoricalView` rows.
 */
export async function resolvePlexViewMetadata(
  db: Database,
  views: readonly GuidEntry[],
): Promise<ResolvedHistoryMeta[]> {
  if (views.length === 0) return [];
  const guids = views.flatMap((v) =>
    [v.seriesGuid, v.guid].flatMap((g) => (g !== null && g !== "" ? [g] : [])),
  );
  const titles = views.map((v) =>
    v.kind === "episode" ? (v.seriesTitle ?? v.title) : v.title,
  );
  const guidMap = await loadGuidMap(db, guids);
  const refs = [...guidMap.values()].map((g) => ({
    kind: g.kind,
    tmdbId: g.tmdbId,
  }));
  const [mediaLookup, summaryByTitle] = await Promise.all([
    loadMediaLookup(db, refs, titles),
    loadSummaryByTitle(db, titles),
  ]);

  return views.map((view) =>
    resolveSinglePlexView(view, guidMap, mediaLookup, summaryByTitle),
  );
}

/**
 * Resolves poster thumbnails and clickable links for `PlaybackSession` rows
 * whose `media` reference is null (e.g. off-disk Tautulli/Plex sessions).
 */
export async function resolveSessionFallbackMetadata(
  db: Database,
  sessions: readonly {
    mediaType: string;
    title: string;
    seriesTitle: string | null;
    media: MediaReference | null;
  }[],
): Promise<ResolvedHistoryMeta[]> {
  const unresolvedTitles = sessions
    .filter((s) => s.media === null)
    .map((s) => (s.seriesTitle ?? s.title).trim())
    .filter((t) => t !== "");
  const [mediaLookup, summaryByTitle] =
    unresolvedTitles.length === 0
      ? [
          {
            byTmdb: new Map<
              string,
              { id: string; posterPath: string | null }
            >(),
            byTitle: new Map<
              string,
              {
                id: string;
                kind: WatchKind;
                tmdbId: number | null;
                posterPath: string | null;
              }
            >(),
          },
          new Map<
            string,
            { kind: WatchKind; tmdbId: number; posterPath: string | null }
          >(),
        ]
      : await Promise.all([
          loadMediaLookup(db, [], unresolvedTitles),
          loadSummaryByTitle(db, unresolvedTitles),
        ]);

  return sessions.map((session) => {
    if (session.media !== null) {
      return {
        posterPath: session.media.artwork.posterPath,
        href: mediaHref(session.media.rootMediaId),
        catalog: null,
      };
    }
    const watchKind: WatchKind =
      session.mediaType === "movie" ? "movie" : "series";
    const name = session.seriesTitle ?? session.title;
    const byName = mediaLookup.byTitle.get(titleKey(watchKind, name));
    if (byName !== undefined) {
      return {
        posterPath: byName.posterPath,
        href: mediaHref(byName.id),
        catalog:
          byName.tmdbId === null
            ? null
            : { kind: byName.kind, tmdbId: byName.tmdbId },
      };
    }
    const summary = summaryByTitle.get(titleKey(watchKind, name));
    if (summary !== undefined) {
      return {
        posterPath: summary.posterPath,
        href: catalogHref(summary.kind, summary.tmdbId),
        catalog: { kind: summary.kind, tmdbId: summary.tmdbId },
      };
    }
    return { posterPath: null, href: null, catalog: null };
  });
}

export async function enrichSessionViews<
  SessionView extends {
    mediaType: string;
    title: string;
    seriesTitle: string | null;
    media: MediaReference | null;
  },
>(db: Database, views: readonly SessionView[]) {
  const meta = await resolveSessionFallbackMetadata(db, views);
  return views.map((view, index) => ({ ...view, ...meta[index] }));
}

export async function enrichTimelineEntries<
  SessionRow extends {
    mediaType: string;
    title: string;
    seriesTitle: string | null;
    media: MediaReference | null;
  },
  PlexViewRow extends {
    kind: "plex_view";
    mediaKind: string;
    guid: string | null;
    seriesGuid: string | null;
    title: string;
    seriesTitle: string | null;
  },
>(
  db: Database,
  entries: readonly ({ kind: "session"; session: SessionRow } | PlexViewRow)[],
) {
  const sessions = entries.flatMap((e) =>
    e.kind === "session" ? [e.session] : [],
  );
  const plexViews = entries.flatMap((e) => (e.kind === "plex_view" ? [e] : []));
  const [sessionMeta, plexMeta] = await Promise.all([
    resolveSessionFallbackMetadata(db, sessions),
    resolvePlexViewMetadata(
      db,
      plexViews.map((v) => ({
        guid: v.guid,
        seriesGuid: v.seriesGuid,
        kind: v.mediaKind === "movie" ? "movie" : "episode",
        title: v.title,
        seriesTitle: v.seriesTitle,
      })),
    ),
  ]);
  let sIdx = 0;
  let pIdx = 0;
  return entries.map((entry) => {
    if (entry.kind === "session") {
      return {
        kind: "session" as const,
        session: { ...entry.session, ...sessionMeta[sIdx++] },
      };
    }
    const { guid: _g, seriesGuid: _sg, ...rest } = entry;
    return { ...rest, ...plexMeta[pIdx++] };
  });
}
