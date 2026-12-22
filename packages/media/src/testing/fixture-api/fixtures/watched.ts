import {
  WatchedCatalogQuerySchema,
  WatchedCatalogResponseSchema,
  type ViewerWatch,
  type WatchedCatalogItem,
  type WatchedCatalogResponse,
} from "#shared/watch-history/contract.ts";
import { filterAndSortWatchedItems } from "#shared/watch-history/query.ts";
import type { FixtureScenario } from "#testing/fixture-api/scenario.ts";
import { posterPath } from "./artwork.ts";
import { TITLES, titleNamed } from "./titles.ts";

const WATCHED_ITEMS: readonly WatchedCatalogItem[] = [
  {
    kind: "series",
    tmdbId: 1396,
    title: "Breaking Bad",
    year: 2008,
    posterPath: posterPath("Breaking Bad"),
    watchCount: 62,
    episodesWatched: 62,
    firstWatchedAt: "2018-02-11T03:15:00.000Z",
    lastWatchedAt: "2024-03-19T04:40:00.000Z",
    source: "plex",
    onDisk: false,
    mediaId: null,
  },
  {
    kind: "movie",
    tmdbId: 693_134,
    title: "Dune: Part Two",
    year: 2024,
    posterPath: posterPath("Dune: Part Two"),
    watchCount: 3,
    episodesWatched: 0,
    firstWatchedAt: "2024-05-20T01:10:00.000Z",
    lastWatchedAt: "2026-09-14T02:20:00.000Z",
    source: "mixed",
    onDisk: true,
    mediaId: titleNamed("Dune: Part Two").id,
  },
  {
    kind: "series",
    tmdbId: 95_396,
    title: "Severance",
    year: 2022,
    posterPath: posterPath("Severance"),
    watchCount: 16,
    episodesWatched: 16,
    firstWatchedAt: "2022-04-08T03:00:00.000Z",
    lastWatchedAt: "2026-10-18T01:45:00.000Z",
    source: "mixed",
    onDisk: true,
    mediaId: titleNamed("Severance").id,
  },
  {
    kind: "movie",
    tmdbId: 155,
    title: "The Dark Knight",
    year: 2008,
    posterPath: posterPath("The Dark Knight"),
    watchCount: 4,
    episodesWatched: 0,
    firstWatchedAt: "2017-11-03T02:00:00.000Z",
    lastWatchedAt: "2023-08-22T03:30:00.000Z",
    source: "plex",
    onDisk: false,
    mediaId: null,
  },
  {
    kind: "series",
    tmdbId: 1398,
    title: "The Sopranos",
    year: 1999,
    posterPath: posterPath("The Sopranos"),
    watchCount: 86,
    episodesWatched: 86,
    firstWatchedAt: "2019-01-12T04:00:00.000Z",
    lastWatchedAt: "2022-11-29T05:15:00.000Z",
    source: "plex",
    onDisk: false,
    mediaId: null,
  },
  {
    kind: "series",
    tmdbId: 136_315,
    title: "The Bear",
    year: 2022,
    posterPath: posterPath("The Bear"),
    watchCount: 28,
    episodesWatched: 28,
    firstWatchedAt: "2022-07-04T02:10:00.000Z",
    lastWatchedAt: "2026-08-03T01:05:00.000Z",
    source: "tautulli",
    onDisk: true,
    mediaId: titleNamed("The Bear").id,
  },
  {
    kind: "movie",
    tmdbId: 496_243,
    title: "Parasite",
    year: 2019,
    posterPath: posterPath("Parasite"),
    watchCount: 2,
    episodesWatched: 0,
    firstWatchedAt: "2020-02-15T01:30:00.000Z",
    lastWatchedAt: "2025-10-12T02:00:00.000Z",
    source: "mixed",
    onDisk: true,
    mediaId: titleNamed("Parasite").id,
  },
  {
    kind: "movie",
    tmdbId: 129,
    title: "Spirited Away",
    year: 2001,
    posterPath: posterPath("Spirited Away"),
    watchCount: 5,
    episodesWatched: 0,
    firstWatchedAt: "2017-06-19T00:45:00.000Z",
    lastWatchedAt: "2026-06-02T01:30:00.000Z",
    source: "mixed",
    onDisk: true,
    mediaId: titleNamed("Spirited Away").id,
  },
];

const BY_KEY = new Map(
  WATCHED_ITEMS.map((item) => [`${item.kind}:${String(item.tmdbId)}`, item]),
);

export function fixtureViewerWatch(
  kind: "movie" | "series",
  tmdbId: number,
  scenario: FixtureScenario = "default",
): ViewerWatch | null {
  if (scenario === "new-household") return null;
  const item = BY_KEY.get(`${kind}:${String(tmdbId)}`);
  if (item === undefined) return null;
  return {
    watched: true,
    watchCount: item.watchCount,
    episodesWatched: item.episodesWatched,
    firstWatchedAt: item.firstWatchedAt,
    lastWatchedAt: item.lastWatchedAt,
  };
}

export function watchedCatalog(
  parameters: URLSearchParams,
  scenario: FixtureScenario,
): WatchedCatalogResponse {
  const query = WatchedCatalogQuerySchema.parse(Object.fromEntries(parameters));
  const source = scenario === "new-household" ? [] : WATCHED_ITEMS;
  const filtered = filterAndSortWatchedItems(source, query);
  const page = filtered.slice(query.offset, query.offset + query.limit);
  const earliest = source.reduce<string | null>(
    (min, item) =>
      min === null || item.firstWatchedAt < min ? item.firstWatchedAt : min,
    null,
  );
  return WatchedCatalogResponseSchema.parse({
    items: page,
    totalCount: filtered.length,
    hasMore: query.offset + page.length < filtered.length,
    stats: {
      totalMovies: source.filter((item) => item.kind === "movie").length,
      totalSeries: source.filter((item) => item.kind === "series").length,
      totalPlays: source.reduce((sum, item) => sum + item.watchCount, 0),
      earliestWatchedAt: earliest,
    },
  });
}

export function fixturePlexViewMeta(name: string) {
  const matched = TITLES.find((t) => t.title === name);
  return {
    posterPath: name === "" ? null : posterPath(name),
    href:
      matched === undefined ? null : `/media/${encodeURIComponent(matched.id)}`,
    catalog:
      matched === undefined
        ? null
        : { kind: matched.kind, tmdbId: matched.tmdbId },
  };
}

export function fixtureHistoryExtras(
  rows: readonly {
    title: string;
    seriesTitle: string | null;
    startedAt: string;
  }[],
  volume: number,
) {
  return {
    totalPlays: rows.length * volume,
    uniqueTitles: new Set(rows.map((row) => row.seriesTitle ?? row.title)).size,
    earliestWatchedAt:
      rows.length === 0
        ? null
        : rows.reduce(
            (min, row) => (row.startedAt < min ? row.startedAt : min),
            rows[0]?.startedAt ?? "",
          ),
  };
}

export function rankFixturePlayback<Row extends { watchedMs: number }>(
  rows: readonly Row[],
  volume: number,
  label: (row: Row) => string,
): { label: string; plays: number; watchedMs: number }[] {
  const groups = new Map<
    string,
    { label: string; plays: number; watchedMs: number }
  >();
  for (const row of rows) {
    const key = label(row);
    const group = groups.get(key) ?? { label: key, plays: 0, watchedMs: 0 };
    groups.set(key, {
      label: key,
      plays: group.plays + volume,
      watchedMs: group.watchedMs + row.watchedMs * volume,
    });
  }
  return [...groups.values()]
    .sort(
      (left, right) =>
        right.plays - left.plays || right.watchedMs - left.watchedMs,
    )
    .slice(0, 8);
}
