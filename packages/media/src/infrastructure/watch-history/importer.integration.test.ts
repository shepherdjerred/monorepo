import { Hono } from "hono";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { z } from "zod";
import type { MediaActor } from "#application/auth.ts";
import { TmdbClient } from "#integrations/tmdb.ts";
import { startMediaTestPostgres } from "#testing/postgres.ts";
import { createPlexGuidResolver, type GuidFetcher } from "./guid-resolver.ts";
import {
  importWatchHistory,
  parsePlexSettingsRows,
  parseTautulliHistoryRows,
} from "./importer.ts";
import { activatePlaybackCollector } from "./live-sync.ts";
import { createWatchHistoryService } from "./service.ts";
import { listWatchedCatalog } from "./watched-service.ts";
import { PrismaPlaybackCollector } from "#infrastructure/playback/collector.ts";
import { PrismaPlaybackHistory } from "#infrastructure/playback/service.ts";
import { TmdbCatalogApplication } from "#infrastructure/catalog.ts";
import { readMediaDetail } from "#infrastructure/visibility/media-detail.ts";
import { registerWatchHistoryRoutes } from "#server/household/watch-history.ts";
import { mediaErrorResponse } from "#server/validation.ts";
import { PlaybackTimelineSchema } from "#shared/household/playback.ts";
import {
  HistoryAggregateStatsSchema,
  WatchedCatalogResponseSchema,
} from "#shared/watch-history/contract.ts";

let cluster: Awaited<ReturnType<typeof startMediaTestPostgres>>;

const SERVER_ID = "plex-server-wave5-5";
const PUBLIC_ORIGIN = "http://localhost:3000";

const UnifiedHistorySchema = PlaybackTimelineSchema.extend({
  stats: HistoryAggregateStatsSchema,
});

function requestUrl(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.toString() : input.url;
}

function createCloudFetcher() {
  return vi.fn<GuidFetcher>((input) => {
    const target = requestUrl(input);
    if (target.endsWith("/bb-show-key")) {
      return Promise.resolve(
        Response.json({
          MediaContainer: {
            Metadata: [
              {
                type: "show",
                title: "Breaking Bad",
                year: 2008,
                Guid: [{ id: "tmdb://1396" }],
              },
            ],
          },
        }),
      );
    }
    if (target.endsWith("/dune2-movie-key")) {
      return Promise.resolve(
        Response.json({
          MediaContainer: {
            Metadata: [
              {
                type: "movie",
                title: "Dune: Part Two",
                year: 2024,
                Guid: [{ id: "tmdb://693134" }],
              },
            ],
          },
        }),
      );
    }
    return Promise.resolve(new Response("Not Found", { status: 404 }));
  });
}

function createTmdbStub(): TmdbClient {
  return new TmdbClient({ kind: "bearer", token: "test-token" }, (url) => {
    const href = url.toString();
    if (href.includes("/search/multi")) {
      return Promise.resolve(
        Response.json({
          page: 1,
          total_pages: 1,
          results: [
            {
              id: 1396,
              media_type: "tv",
              name: "Breaking Bad",
              original_name: "Breaking Bad",
              overview: "Chemistry teacher",
              first_air_date: "2008-01-20",
              poster_path: "/1396-poster.jpg",
              backdrop_path: null,
              original_language: "en",
            },
          ],
        }),
      );
    }
    if (href.includes("/trending/all")) {
      return Promise.resolve(
        Response.json({
          page: 1,
          total_pages: 1,
          results: [
            {
              id: 693_134,
              media_type: "movie",
              title: "Dune: Part Two",
              original_title: "Dune: Part Two",
              overview: "Arrakis",
              release_date: "2024-03-01",
              poster_path: "/693134-poster.jpg",
              backdrop_path: null,
              original_language: "en",
            },
          ],
        }),
      );
    }
    if (href.includes("/tv/1396")) {
      return Promise.resolve(
        Response.json({
          id: 1396,
          name: "Breaking Bad",
          original_name: "Breaking Bad",
          overview: "Chemistry teacher",
          first_air_date: "2008-01-20",
          poster_path: "/1396-poster.jpg",
          backdrop_path: null,
          original_language: "en",
          seasons: [],
        }),
      );
    }
    return Promise.resolve(new Response("Not Found", { status: 404 }));
  });
}

function createRouteTestApp(
  getActor: () => MediaActor,
  service: ReturnType<typeof createWatchHistoryService>,
) {
  const app = new Hono<{
    Variables: { actor: MediaActor; requestId: string };
  }>();
  app.onError(mediaErrorResponse(vi.fn()));
  app.use("/api/*", async (c, next) => {
    c.set("actor", getActor());
    c.set("requestId", "req-test");
    await next();
  });
  registerWatchHistoryRoutes(app, service);
  return app;
}

let owner: MediaActor;
let member: MediaActor;
let duneMediaId: string;
let fetcher: ReturnType<typeof createCloudFetcher>;

beforeAll(async () => {
  cluster = await startMediaTestPostgres();
  const db = cluster.database;
  const ownerRow = await db.mediaUser.create({
    data: {
      plexAccountId: "plex-owner-1",
      displayName: "Jerred",
      role: "owner",
    },
  });
  const memberRow = await db.mediaUser.create({
    data: {
      plexAccountId: "plex-member-2",
      displayName: "Sam",
      role: "member",
    },
  });
  await db.plexIdentityMapping.create({
    data: {
      userId: ownerRow.id,
      serverMachineId: SERVER_ID,
      serverAccountId: "1",
      kind: "owner",
      permittedSectionIds: ["movies", "tv"],
      permittedMediaKinds: ["movie", "series"],
      verifiedAt: new Date(),
    },
  });
  owner = { ...ownerRow, restricted: false };
  member = { ...memberRow, restricted: false };
  fetcher = createCloudFetcher();
});

afterAll(async () => {
  if (cluster !== undefined) await cluster.close();
});

test("resolves & caches plex:// GUIDs and upserts PlexHistoricalView incrementally without 409", async () => {
  const db = cluster.database;
  const resolveGuid = createPlexGuidResolver(db, {
    plexToken: "test-token",
    fetcher,
    fetchTmdbPoster: (_kind, tmdbId) =>
      Promise.resolve(`/${String(tmdbId)}-poster.jpg`),
  });

  const plexRows = parsePlexSettingsRows(
    [
      {
        id: 1001,
        account_id: 1,
        guid: "plex://movie/dune2-movie-key",
        view_count: 2,
        last_viewed_at: "2024-05-15T02:00:00.000Z",
        title: "Dune: Part Two",
        year: 2024,
        media_type: 1,
      },
      {
        id: 1002,
        account_id: 1,
        guid: "plex://episode/bb-s01e01",
        grandparent_guid: "plex://show/bb-show-key",
        view_count: 1,
        last_viewed_at: "2018-02-11T03:00:00.000Z",
        title: "Pilot",
        grandparent_title: "Breaking Bad",
        media_type: 4,
        season_number: 1,
        episode_number: 1,
      },
      {
        id: 1003,
        account_id: 9999,
        guid: "tmdb://603",
        view_count: 1,
        last_viewed_at: "2020-01-01T00:00:00.000Z",
        title: "Unmapped User Movie",
        media_type: 1,
      },
    ],
    { serverMachineId: SERVER_ID },
  );
  const tautulliRows = parseTautulliHistoryRows(
    [
      {
        id: 2001,
        user_id: 1,
        started: 1_710_820_000,
        stopped: 1_710_823_200,
        percent_complete: 98,
        media_type: "episode",
        title: "Ozymandias",
        grandparent_title: "Breaking Bad",
        guid: "plex://episode/bb-s05e14",
        grandparent_guid: "plex://show/bb-show-key",
        season_number: 5,
        episode_number: 14,
      },
    ],
    { serverMachineId: SERVER_ID },
  );

  const firstImport = await importWatchHistory(db, {
    entries: [...plexRows, ...tautulliRows],
    resolveGuid,
    serverMachineId: SERVER_ID,
  });
  expect(firstImport).toEqual({
    imported: 3,
    skippedUnmapped: 1,
    resolvedGuids: 3,
    unresolvedGuids: 0,
    summariesUpdated: 2,
  });
  expect(fetcher).toHaveBeenCalledTimes(2);

  const cachedGuid = await db.plexGuidIdentity.findUnique({
    where: { plexGuid: "plex://show/bb-show-key" },
  });
  expect(cachedGuid).toMatchObject({
    kind: "series",
    tmdbId: 1396,
    title: "Breaking Bad",
    posterPath: "/1396-poster.jpg",
  });

  // Incremental replay with updated viewCount -> zero 409, zero new fetches
  const secondImport = await importWatchHistory(db, {
    entries: parsePlexSettingsRows(
      [
        {
          id: 1001,
          account_id: 1,
          guid: "plex://movie/dune2-movie-key",
          view_count: 3,
          last_viewed_at: "2026-09-14T02:20:00.000Z",
          title: "Dune: Part Two",
          year: 2024,
          media_type: 1,
        },
        {
          id: 1004,
          account_id: 1,
          guid: "plex://episode/bb-s05e16",
          grandparent_guid: "plex://show/bb-show-key",
          view_count: 1,
          last_viewed_at: "2024-03-20T04:40:00.000Z",
          title: "Felina",
          grandparent_title: "Breaking Bad",
          media_type: 4,
          season_number: 5,
          episode_number: 16,
        },
      ],
      { serverMachineId: SERVER_ID },
    ),
    resolveGuid: createPlexGuidResolver(db, {
      plexToken: "test-token",
      fetcher,
    }),
    serverMachineId: SERVER_ID,
  });
  expect(secondImport).toEqual({
    imported: 1,
    skippedUnmapped: 0,
    resolvedGuids: 2,
    unresolvedGuids: 0,
    summariesUpdated: 2,
  });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test("preserves UserWatchSummary after MediaItem deletion and updates on live collector completion", async () => {
  const db = cluster.database;
  const duneMedia = await db.mediaItem.create({
    data: {
      kind: "movie",
      tmdbId: 693_134,
      title: "Dune: Part Two",
      year: 2024,
      availability: "available",
      posterPath: "/693134-poster.jpg",
    },
  });
  duneMediaId = duneMedia.id;
  const bbMedia = await db.mediaItem.create({
    data: {
      kind: "series",
      tmdbId: 1396,
      title: "Breaking Bad",
      year: 2008,
      availability: "available",
      posterPath: "/1396-poster.jpg",
    },
  });
  // Removing Breaking Bad from disk must NOT erase UserWatchSummary
  await db.mediaItem.delete({ where: { id: bbMedia.id } });

  const watchedAll = await listWatchedCatalog(db, owner, {
    kind: "all",
    onDisk: "all",
    sort: "recent",
    limit: 48,
    offset: 0,
  });
  expect(watchedAll.stats).toMatchObject({
    totalMovies: 1,
    totalSeries: 1,
    totalPlays: 6,
    earliestWatchedAt: "2018-02-11T03:00:00.000Z",
  });
  expect(watchedAll.items).toEqual([
    expect.objectContaining({
      kind: "movie",
      tmdbId: 693_134,
      watchCount: 3,
      onDisk: true,
      mediaId: duneMediaId,
    }),
    expect.objectContaining({
      kind: "series",
      tmdbId: 1396,
      episodesWatched: 3,
      source: "mixed",
      onDisk: false,
      mediaId: null,
    }),
  ]);

  const offDisk = await listWatchedCatalog(db, owner, {
    kind: "series",
    onDisk: "off_disk",
    sort: "title",
    q: "breaking",
    limit: 48,
    offset: 0,
  });
  expect(offDisk.items.map((item) => item.tmdbId)).toEqual([1396]);

  // Activate PlaybackCollector cleanly without legacy handoff gates
  const activated = await activatePlaybackCollector(
    db,
    SERVER_ID,
    new Date("2026-10-01T00:00:00.000Z"),
  );
  expect(activated.collectionStartedAt).toBe("2026-10-01T00:00:00.000Z");

  await db.plexBinding.create({
    data: {
      mediaId: duneMediaId,
      serverMachineId: SERVER_ID,
      sectionKey: "movies",
      ratingKey: "rk-dune2",
      filePath: "/movies/Dune.Part.Two.mkv",
    },
  });
  const collector = new PrismaPlaybackCollector(
    db,
    {
      sessions: () =>
        Promise.resolve([
          {
            sessionId: "live-sess-1",
            serverAccountId: "1",
            ratingKey: "rk-dune2",
            title: "Dune: Part Two",
            seriesTitle: null,
            mediaType: "movie",
            platform: "Apple TV",
            playerId: "atv-1",
            state: "stopped",
            durationMs: 9_960_000,
            progressMs: 9_500_000,
            decision: "direct_play",
          },
        ]),
    },
    SERVER_ID,
    () => new Date("2026-10-02T01:00:00.000Z"),
  );
  expect(await collector.reconcile()).toEqual({
    observed: 1,
    completed: 1,
    rejections: [],
  });
  const summary = await db.userWatchSummary.findUnique({
    where: {
      userId_kind_tmdbId: {
        userId: owner.id,
        kind: "movie",
        tmdbId: 693_134,
      },
    },
  });
  expect(summary?.watchCount).toBe(4);
});

test("enriches Discover, Search, Catalog/Library Title viewerWatch, and /watched + /history + import HTTP endpoints", async () => {
  const db = cluster.database;
  const catalogApp = new TmdbCatalogApplication(db, createTmdbStub(), {
    serverMachineId: SERVER_ID,
    sections: { movie: "movies", series: "tv" },
  });

  const searchResult = await catalogApp.search(owner, "Breaking Bad", 1);
  expect(searchResult.results[0]?.viewerWatch).toMatchObject({
    watched: true,
    episodesWatched: 3,
  });
  const discoverResult = await catalogApp.discover(owner, "trending", 1);
  expect(discoverResult.results[0]?.viewerWatch).toMatchObject({
    watched: true,
    watchCount: 4,
  });
  const catalogTitle = await catalogApp.details(owner, "series", 1396);
  expect(catalogTitle.viewerWatch).toMatchObject({
    watched: true,
    episodesWatched: 3,
  });
  const libraryDetail = await readMediaDetail(db, {
    actor: owner,
    mediaId: duneMediaId,
    expectedKind: "movie",
    plexAccess: {
      serverMachineId: SERVER_ID,
      sectionId: "movies",
      sectionType: "movie",
    },
    sections: { movie: "movies", series: "tv" },
    serverMachineId: SERVER_ID,
    movieSectionId: "movies",
  });
  expect(libraryDetail.viewerWatch).toMatchObject({
    watched: true,
    watchCount: 4,
  });

  const playbackService = new PrismaPlaybackHistory(
    db,
    { serverMachineId: SERVER_ID, sections: { movie: "movies", series: "tv" } },
    () => new Date("2026-10-03T00:00:00.000Z"),
  );
  const service = createWatchHistoryService({
    db,
    serverMachineId: SERVER_ID,
    playback: playbackService,
    resolveGuid: createPlexGuidResolver(db, { fetcher }),
  });
  let activeActor: MediaActor = owner;
  const app = createRouteTestApp(() => activeActor, service);

  const watchedRes = await app.request(`${PUBLIC_ORIGIN}/api/v1/watched`);
  expect(watchedRes.status).toBe(200);
  expect(
    WatchedCatalogResponseSchema.parse(await watchedRes.json()).items,
  ).toHaveLength(2);

  const historyRes = await app.request(`${PUBLIC_ORIGIN}/api/v1/history`);
  expect(historyRes.status).toBe(200);
  const historyBody = UnifiedHistorySchema.parse(await historyRes.json());
  expect(historyBody.stats).toMatchObject({
    totalPlays: 7,
    uniqueTitles: 2,
    earliestWatchedAt: "2018-02-11T03:00:00.000Z",
  });
  expect(
    historyBody.items.find(
      (row) => row.kind === "plex_view" && row.seriesTitle === "Breaking Bad",
    ),
  ).toMatchObject({
    posterPath: "/1396-poster.jpg",
    href: "/catalog/series/1396",
    catalog: { kind: "series", tmdbId: 1396 },
  });
  expect(
    historyBody.items.find(
      (row) => row.kind === "plex_view" && row.title === "Dune: Part Two",
    ),
  ).toMatchObject({
    posterPath: "/693134-poster.jpg",
    href: `/media/${duneMediaId}`,
  });

  const importRes = await app.request(
    `${PUBLIC_ORIGIN}/api/v1/manage/watch-history/import`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        format: "normalized",
        entries: [
          {
            source: "plex",
            viewSource: "view",
            sourceViewId: 3001,
            userId: owner.id,
            guid: "tmdb://movie/155",
            kind: "movie",
            title: "The Dark Knight",
            year: 2008,
            viewedAt: "2017-11-03T02:00:00.000Z",
            viewCount: 1,
          },
        ],
      }),
    },
  );
  expect(importRes.status).toBe(200);
  expect(
    z.record(z.string(), z.number()).parse(await importRes.json()),
  ).toEqual({
    imported: 1,
    skippedUnmapped: 0,
    resolvedGuids: 1,
    unresolvedGuids: 0,
    summariesUpdated: 1,
  });

  activeActor = member;
  const forbiddenRes = await app.request(
    `${PUBLIC_ORIGIN}/api/v1/manage/watch-history/import`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ entries: [] }),
    },
  );
  expect(forbiddenRes.status).toBe(403);
});

test("SQL-pushed watched catalog handles sorts, pagination, past-end offsets, literal search wildcards, and import invalidates stats cache", async () => {
  const db = cluster.database;
  const playbackService = new PrismaPlaybackHistory(
    db,
    { serverMachineId: SERVER_ID, sections: { movie: "movies", series: "tv" } },
    () => new Date("2026-10-03T00:00:00.000Z"),
  );

  // Warm the playback statistics cache for owner.
  const beforeImport = await playbackService.statistics(owner, { limit: 50 });
  expect(beforeImport.uniqueTitles).toBe(3);

  // Importing a new watch-history entry invalidates the cached statistics immediately.
  await importWatchHistory(db, {
    entries: [
      {
        source: "plex",
        viewSource: "view",
        sourceViewId: 4001,
        userId: owner.id,
        guid: "tmdb://movie/157336",
        tmdbId: 157_336,
        kind: "movie",
        title: "Interstellar",
        seriesTitle: null,
        seriesGuid: null,
        seasonNumber: null,
        episodeNumber: null,
        year: 2014,
        posterPath: null,
        viewedAt: "2019-01-01T00:00:00.000Z",
        viewCount: 5,
      },
    ],
    resolveGuid: createPlexGuidResolver(db, { fetcher }),
    serverMachineId: SERVER_ID,
  });
  const afterImport = await playbackService.statistics(owner, { limit: 50 });
  expect(afterImport.uniqueTitles).toBe(4);

  // SQL sorting across all 4 sort orders + pagination + offset past end.
  const byMostWatched = await listWatchedCatalog(db, owner, {
    kind: "all",
    onDisk: "all",
    sort: "most_watched",
    limit: 2,
    offset: 0,
  });
  expect(byMostWatched.totalCount).toBe(4);
  expect(byMostWatched.hasMore).toBe(true);
  expect(byMostWatched.items.map((item) => item.title)).toEqual([
    "Interstellar",
    "Dune: Part Two",
  ]);

  const byYear = await listWatchedCatalog(db, owner, {
    kind: "all",
    onDisk: "all",
    sort: "year",
    limit: 10,
    offset: 0,
  });
  expect(byYear.items.map((item) => item.year)).toEqual([
    2024, 2014, 2008, 2008,
  ]);

  const pastEnd = await listWatchedCatalog(db, owner, {
    kind: "all",
    onDisk: "on_disk",
    sort: "recent",
    limit: 10,
    offset: 50,
  });
  expect(pastEnd.items).toEqual([]);
  expect(pastEnd.totalCount).toBe(1);
  expect(pastEnd.hasMore).toBe(false);
  expect(pastEnd.stats.totalMovies).toBe(3);
  expect(pastEnd.stats.totalSeries).toBe(1);

  // SQL LIKE metacharacters must be treated literally.
  const wildcard = await listWatchedCatalog(db, owner, {
    kind: "all",
    onDisk: "all",
    sort: "title",
    q: "%",
    limit: 10,
    offset: 0,
  });
  expect(wildcard.items).toEqual([]);
  expect(wildcard.totalCount).toBe(0);
});
