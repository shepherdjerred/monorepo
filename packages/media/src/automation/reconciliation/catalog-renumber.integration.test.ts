import { expect, test } from "vitest";
import { automationTestHarness } from "#testing/automation.ts";
import { createCatalogActivities } from "./catalog.ts";

const { database, context } = automationTestHarness();

type Listed = { id: number; season: number; number: number };

test("a refresh follows TMDB when it renumbers, moves, removes and restores episodes", async () => {
  const seriesTmdb = 8100;
  const original = [
    { id: 8101, season: 1, number: 1 },
    { id: 8102, season: 1, number: 2 },
    { id: 8103, season: 1, number: 3 },
    { id: 8201, season: 2, number: 1 },
  ];
  const series = await createSeries(seriesTmdb);
  await refresh(series.id, seriesTmdb, original);
  const removed = await episode(8102);
  await database().mediaIntent.create({
    data: {
      mediaId: removed.id,
      editionRootId: series.id,
      libraryMonitoring: true,
      monitoring: true,
      desiredPresence: true,
    },
  });

  await refresh(series.id, seriesTmdb, [
    { id: 8101, season: 1, number: 1 },
    { id: 8103, season: 1, number: 2 },
    { id: 8201, season: 1, number: 3 },
    { id: 8202, season: 2, number: 1 },
  ]);

  expect(await coordinates(series.id)).toEqual([
    [8101, 1, 1],
    [8103, 1, 2],
    [8201, 1, 3],
    [8202, 2, 1],
  ]);
  expect(await episode(8102)).toMatchObject({
    id: removed.id,
    parentId: null,
    seasonNumber: null,
    episodeNumber: null,
  });
  expect(await monitoring(removed.id)).toBe(false);

  await refresh(series.id, seriesTmdb, original);

  expect(await coordinates(series.id)).toEqual([
    [8101, 1, 1],
    [8102, 1, 2],
    [8103, 1, 3],
    [8201, 2, 1],
  ]);
  expect(await monitoring(removed.id)).toBe(true);
});

test("a season TMDB lists without episodes keeps the ones already known", async () => {
  const seriesTmdb = 8300;
  const series = await createSeries(seriesTmdb);
  await refresh(series.id, seriesTmdb, [{ id: 8301, season: 1, number: 1 }]);
  await refresh(series.id, seriesTmdb, []);
  expect(await coordinates(series.id)).toEqual([[8301, 1, 1]]);
});

test("a refresh never takes an episode from another series", async () => {
  const first = await createSeries(8400);
  const second = await createSeries(8500);
  await refresh(first.id, 8400, [{ id: 8401, season: 1, number: 1 }]);
  await expect(
    refresh(second.id, 8500, [{ id: 8401, season: 1, number: 1 }]),
  ).rejects.toThrow("Catalog episode belongs to another series");
});

function createSeries(tmdbId: number) {
  return database().mediaItem.create({
    data: { kind: "series", title: `Series ${String(tmdbId)}`, tmdbId },
  });
}

async function refresh(
  mediaId: string,
  tmdbId: number,
  listed: readonly Listed[],
) {
  const activities = createCatalogActivities(
    context((url) => Promise.resolve(tmdb(url, tmdbId, listed))),
  );
  const operation = await database().operation.create({
    data: { kind: "refresh_catalog", targetId: mediaId, payload: {} },
  });
  const input = {
    kind: "refresh_catalog" as const,
    operationId: operation.id,
    mediaId,
    generation: 0,
    recoveryEpoch: 0,
    cursor: null,
  };
  for (;;) {
    const page = await activities.refreshMediaCatalog(input);
    if (page.nextCursor === null) return;
  }
}

function tmdb(url: URL, id: number, listed: readonly Listed[]): Response {
  if (url.pathname.endsWith("/search/tv"))
    return Response.json({ results: [] });
  if (url.pathname.endsWith("/alternative_titles"))
    return Response.json({ id, results: [] });
  if (url.pathname.endsWith("/external_ids"))
    return Response.json({ id, imdb_id: null, tvdb_id: null });
  const season = /\/season\/(\d+)$/u.exec(url.pathname)?.[1];
  if (season !== undefined)
    return Response.json({
      episodes: listed
        .filter((item) => item.season === Number(season))
        .map((item) => ({
          id: item.id,
          name: `Episode ${String(item.id)}`,
          overview: "",
          season_number: item.season,
          episode_number: item.number,
          air_date: "2021-02-03",
          runtime: 24,
        })),
    });
  return Response.json({
    id,
    name: `Series ${String(id)}`,
    original_name: `Series ${String(id)}`,
    overview: "",
    first_air_date: "2020-01-01",
    poster_path: null,
    backdrop_path: null,
    original_language: "en",
    status: "Ended",
    seasons: [1, 2].map((number) => ({
      id: id * 10 + number,
      season_number: number,
      episode_count: 1,
      name: `Season ${String(number)}`,
    })),
  });
}

function episode(tmdbId: number) {
  return database().mediaItem.findUniqueOrThrow({
    where: { kind_tmdbId: { kind: "episode", tmdbId } },
  });
}

async function coordinates(seriesId: string) {
  const rows = await database().mediaItem.findMany({
    where: { kind: "episode", parent: { parentId: seriesId } },
    orderBy: [{ seasonNumber: "asc" }, { episodeNumber: "asc" }],
  });
  return rows.map((row) => [row.tmdbId, row.seasonNumber, row.episodeNumber]);
}

async function monitoring(mediaId: string) {
  const intent = await database().mediaIntent.findUniqueOrThrow({
    where: { mediaId_edition: { mediaId, edition: "default" } },
  });
  return intent.monitoring;
}
