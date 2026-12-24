import { expect, test } from "vitest";
import { automationTestHarness } from "#testing/automation.ts";
import { TmdbCatalogApplication } from "#infrastructure/catalog.ts";
import { createCatalogActivities } from "./catalog.ts";

const { database, context } = automationTestHarness();

const seriesArtwork = {
  posterPath: "/series-poster.jpg",
  backdropPath: "/series-backdrop.jpg",
  overview: "A series synopsis.",
  artworkObservedAt: expect.any(Date),
};

/** A title that predates artwork: only a later refresh can observe it. */
async function forgetArtwork(mediaId: string) {
  await database().mediaItem.update({
    where: { id: mediaId },
    data: {
      posterPath: null,
      backdropPath: null,
      overview: null,
      artworkObservedAt: null,
    },
  });
}

/** Seasons and episodes carry no artwork of their own. */
function childrenWithArtwork() {
  return database().mediaItem.count({
    where: {
      kind: { in: ["season", "episode"] },
      OR: [
        { posterPath: { not: null } },
        { backdropPath: { not: null } },
        { overview: { not: null } },
        { artworkObservedAt: { not: null } },
      ],
    },
  });
}

function seriesWithThrottledSecondSeason() {
  let seasonCalls = 0;
  let secondSeasonCalls = 0;
  const ctx = context(async (url) => {
    if (url.pathname.endsWith("/search/tv"))
      return Response.json({
        results: [
          { id: 123, name: "Series", original_name: "Series", vote_count: 50 },
        ],
      });
    if (url.pathname.endsWith("/alternative_titles"))
      return Response.json({
        id: 123,
        results: [
          {
            title: "Original series alias",
            iso_3166_1: "JP",
            type: "original",
          },
        ],
      });
    if (url.pathname.endsWith("/external_ids"))
      return Response.json({ id: 123, imdb_id: "tt0000123", tvdb_id: 456 });
    if (url.pathname.endsWith("/tv/123"))
      return Response.json({
        id: 123,
        name: "Series",
        original_name: "Series",
        overview: "A series synopsis.",
        first_air_date: "2020-01-01",
        poster_path: "/series-poster.jpg",
        backdrop_path: "/series-backdrop.jpg",
        original_language: "ja",
        status: "Ended",
        seasons: [
          { id: 100, season_number: 1, episode_count: 61, name: "Season 1" },
          { id: 101, season_number: 2, episode_count: 0, name: "Season 2" },
        ],
      });
    if (url.pathname.endsWith("/tv/123/season/2")) {
      secondSeasonCalls++;
      return secondSeasonCalls === 1
        ? new Response(null, { status: 429, headers: { "retry-after": "90" } })
        : Response.json({ episodes: [] });
    }
    if (!url.pathname.endsWith("/tv/123/season/1"))
      throw new Error("Unexpected metadata endpoint");
    seasonCalls++;
    return Response.json({
      episodes: Array.from({ length: 61 }, (_, index) => ({
        id: index + 500,
        name: `Episode ${String(index + 1)}`,
        overview: "",
        season_number: 1,
        episode_number: index + 1,
        air_date: index === 0 ? null : "2021-02-03",
        runtime: index === 0 ? null : 24,
      })),
    });
  });
  return { ctx, calls: () => ({ seasonCalls, secondSeasonCalls }) };
}

test("series adoption queues bounded refresh with exact runtime and language evidence", async () => {
  const { ctx, calls } = seriesWithThrottledSecondSeason();
  const db = database();
  const adopted = await new TmdbCatalogApplication(db, ctx.tmdb).adopt(
    "series",
    123,
  );
  expect(calls().seasonCalls).toBe(0);
  expect(await db.mediaItem.count({ where: { kind: "episode" } })).toBe(0);
  const existingSeason = await db.mediaItem.create({
    data: {
      kind: "season",
      title: "Season",
      tmdbId: 100,
      parentId: adopted.mediaId,
      seasonNumber: 1,
    },
  });
  const identities = {
    tmdb: 501,
    seriesTmdb: 123,
    tvdb: 9001,
    plexRatingKey: "episode-key",
    plexSectionId: "2",
    absoluteNumber: 27,
    numberingEvidence: { source: "owner" },
  };
  await db.mediaItem.create({
    data: {
      kind: "episode",
      title: "Old episode title",
      tmdbId: 501,
      parentId: existingSeason.id,
      seasonNumber: 1,
      episodeNumber: 2,
      externalIds: identities,
    },
  });
  const operation = await db.operation.findFirstOrThrow({
    where: { targetId: adopted.mediaId, kind: "refresh_catalog" },
  });
  const input = {
    mediaId: adopted.mediaId,
    operationId: operation.id,
    cursor: null,
  };
  expect(
    await db.mediaItem.findUniqueOrThrow({ where: { id: adopted.mediaId } }),
  ).toMatchObject(seriesArtwork);
  await forgetArtwork(adopted.mediaId);
  const worker = createCatalogActivities(ctx);
  expect(await worker.refreshMediaCatalog(input)).toEqual({
    processed: 25,
    nextCursor: "0:25",
  });
  expect(
    await db.mediaItem.findUniqueOrThrow({ where: { id: adopted.mediaId } }),
  ).toMatchObject({
    seriesStatus: "ended",
    seriesStatusObservedAt: expect.any(Date),
    catalogCompletedAt: null,
    ...seriesArtwork,
  });
  expect(await childrenWithArtwork()).toBe(0);
  expect(await db.mediaItem.count({ where: { kind: "episode" } })).toBe(25);
  // Completion lost after commit: the database cursor resumes without refetch.
  expect(await worker.refreshMediaCatalog(input)).toEqual({
    processed: 25,
    nextCursor: "0:50",
  });
  expect(await worker.refreshMediaCatalog(input)).toEqual({
    processed: 11,
    nextCursor: "1:0",
  });
  const next = { ...input, cursor: "1:0" };
  await expect(worker.refreshMediaCatalog(next)).rejects.toMatchObject({
    service: "tmdb",
    kind: "rate-limited",
    retryAfterSeconds: 90,
  });
  expect(
    await db.operation.count({ where: { kind: "expand_catalog_requests" } }),
  ).toBe(0);
  expect(
    await db.operation.findUniqueOrThrow({ where: { id: input.operationId } }),
  ).toMatchObject({
    result: { catalog: { season: 1, offset: 0 } },
  });
  expect(await worker.refreshMediaCatalog(next)).toEqual({
    processed: 0,
    nextCursor: "2:0",
  });
  expect(calls().secondSeasonCalls).toBe(2);
  expect(await worker.refreshMediaCatalog(input)).toEqual({
    processed: 0,
    nextCursor: null,
  });
  expect(calls().seasonCalls).toBe(1);
  expect(
    await db.mediaItem.findUniqueOrThrow({ where: { id: adopted.mediaId } }),
  ).toMatchObject({ catalogCompletedAt: expect.any(Date) });
  expect(
    await db.mediaReleaseDate.count({
      where: { media: { parentId: existingSeason.id } },
    }),
  ).toBe(61);
  expect(
    await db.mediaItem.findUniqueOrThrow({
      where: { kind_tmdbId: { kind: "episode", tmdbId: 501 } },
    }),
  ).toMatchObject({ externalIds: identities });
  expect(
    await db.mediaItem.findUniqueOrThrow({
      where: { kind_tmdbId: { kind: "episode", tmdbId: 500 } },
    }),
  ).toMatchObject({
    runtimeMinutes: null,
    airDate: null,
    originalLanguage: "ja",
  });
  expect(
    await db.mediaItem.findUniqueOrThrow({
      where: { kind_tmdbId: { kind: "episode", tmdbId: 501 } },
    }),
  ).toMatchObject({ runtimeMinutes: 24, year: 2021, originalLanguage: "ja" });
  expect(
    await db.mediaItem.findUniqueOrThrow({ where: { id: adopted.mediaId } }),
  ).toMatchObject({ catalogState: "ready" });
  expect(
    await db.operation.count({
      where: { targetId: adopted.mediaId, kind: "expand_catalog_requests" },
    }),
  ).toBe(1);
  await new TmdbCatalogApplication(db, ctx.tmdb).adopt("series", 123);
  expect(
    await db.mediaItem.findUniqueOrThrow({ where: { id: adopted.mediaId } }),
  ).toMatchObject({ catalogState: "ready" });
  await db.mediaItem.update({
    where: { kind_tmdbId: { kind: "episode", tmdbId: 501 } },
    data: { externalIds: { ...identities, tmdb: 999 } },
  });
  const conflictingRefresh = await db.operation.create({
    data: { kind: "refresh_catalog", targetId: adopted.mediaId, payload: {} },
  });
  await expect(
    worker.refreshMediaCatalog({
      ...input,
      operationId: conflictingRefresh.id,
    }),
  ).rejects.toThrow("Catalog canonical identity conflicts");
  expect(
    await db.mediaItem.findUniqueOrThrow({
      where: { kind_tmdbId: { kind: "episode", tmdbId: 501 } },
    }),
  ).toMatchObject({ externalIds: { ...identities, tmdb: 999 } });
});
