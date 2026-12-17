import { expect, test } from "vitest";
import {
  historySnapshot,
  type HistoryEvent,
  type HistorySnapshot,
} from "./history-snapshot.ts";
import { historyScorecard } from "./history.ts";
import { simulateRecovery } from "./recovery.ts";

const instance = "a".repeat(64);
const requestedAt = "2026-07-01T12:00:00.000Z";
const movie = {
  scope: "movie" as const,
  active: true,
  requestedAt,
  tmdb: 997_722,
  tvdb: null,
  seasons: [],
};
const show = {
  scope: "season" as const,
  active: true,
  requestedAt,
  tmdb: 997_723,
  tvdb: 883_399,
  seasons: [1],
};
const catalog = { instance, movies: [{ id: "7", tmdb: movie.tmdb }] };
const root = "series:7";
const episode = "episode:1";

function event(
  sequence: number,
  action: HistoryEvent["action"],
  leaf: string | null = episode,
): HistoryEvent {
  return {
    source: leaf === null ? "radarr" : "sonarr",
    instance,
    root: leaf === null ? "7" : root,
    episode: leaf,
    sequence,
    action,
    at: new Date(Date.parse(requestedAt) + sequence * 1000).toISOString(),
    quality: 18,
  };
}

function fixture(): HistorySnapshot {
  return {
    schemaVersion: 1,
    reviewed: 4,
    requests: [
      movie,
      show,
      { ...movie, requestedAt: null },
      { ...show, active: false },
    ],
    roots: [
      {
        source: "sonarr",
        id: root,
        instance,
        tmdb: show.tmdb,
        tvdb: show.tvdb,
      },
      {
        source: "radarr",
        id: "7",
        instance: "b".repeat(64),
        tmdb: movie.tmdb,
        tvdb: null,
      },
    ],
    episodes: [1, 2, 3].map((number) => ({
      id: `episode:${String(number)}`,
      instance,
      parent: root,
      season: number === 3 ? 2 : 1,
      number,
    })),
    searches: [
      { scope: "movie", tmdb: movie.tmdb, season: null },
      { scope: "season", tmdb: show.tmdb, season: 2 },
    ],
    events: [
      event(5, "downloadFolderImported", "episode:2"),
      event(4, "grabbed", "episode:2"),
      event(1, "grabbed"),
      event(2, "downloadFailed"),
      event(3, "downloadFolderImported", "episode:3"),
      { ...event(7, "downloadFolderImported"), at: "2026-06-30T00:00:00.000Z" },
      event(1, "grabbed", null),
      event(8, "downloadFolderImported", null),
    ],
  };
}

test("request timelines reject unbound local IDs and count only later, requested leaves", () => {
  const data = fixture();
  const report = historyScorecard(historySnapshot(data));
  expect(report).toMatchObject({
    requests: 4,
    dated: 3,
    allManagerEvents: { grabs: 3, failed: 1, imports: 4 },
    movies: {
      activeDated: 1,
      retainedSearchOverlap: 1,
      resolved: 0,
      excluded: { unboundSource: 1, undatedActive: 1 },
    },
    seasons: {
      activeDated: 1,
      retainedSearchOverlap: 0,
      resolved: 1,
      excluded: { inactive: 1 },
      stages: {
        withGrab: 1,
        withImport: 1,
        withFailure: 1,
        sameLeafRegrabAfterFailure: 0,
        sameLeafImportAfterFailure: 0,
        allCapturedLeavesImported: 0,
      },
      secondsFromRequest: {
        firstImport: { p50: 5 },
        allCapturedLeavesImported: { samples: 0, p50: null },
      },
    },
  });
  expect(JSON.stringify(report)).not.toContain(instance);
  expect(JSON.stringify(report)).not.toContain(String(movie.tmdb));
  expect(JSON.stringify(report)).not.toContain(requestedAt);
});

test("bounded catalog and chronological retries distinguish first import from full season coverage", () => {
  const data = fixture();
  data.events.push(
    event(10, "downloadFolderImported"),
    event(9, "grabbed"),
    event(12, "downloadFolderImported"),
  );
  const report = historyScorecard(historySnapshot(data, catalog));
  expect(report.movies).toMatchObject({
    resolved: 1,
    stages: { withImport: 1 },
    secondsFromRequest: { firstImport: { p50: 8 } },
  });
  expect(report.seasons).toMatchObject({
    stages: {
      sameLeafRegrabAfterFailure: 1,
      sameLeafImportAfterFailure: 1,
      allCapturedLeavesImported: 1,
    },
    secondsFromRequest: {
      firstImport: { p50: 5 },
      allCapturedLeavesImported: { p50: 10 },
    },
    firstImportManagerQualityIds: { "18": 1 },
  });
  expect(
    historyScorecard(
      historySnapshot({ ...data, events: data.events.toReversed() }, catalog),
    ),
  ).toEqual(report);
});

test("ambiguous or incomplete catalogs and malformed projections cannot manufacture successes", () => {
  const data = fixture();
  data.episodes.push({
    id: "episode:4",
    parent: root,
    instance,
    season: 1,
    number: 1,
  });
  expect(
    historyScorecard(historySnapshot(data)).seasons.excluded.ambiguous,
  ).toBe(1);
  data.episodes = [];
  expect(
    historyScorecard(historySnapshot(data)).seasons.excluded.incompleteSeason,
  ).toBe(1);
  expect(() =>
    historySnapshot(data, { ...catalog, instance: "c".repeat(64) }),
  ).toThrow("Unbound");
  expect(() => historySnapshot({ ...data, reviewed: 5 })).toThrow("incomplete");
  expect(() =>
    historySnapshot({ ...data, events: [...data.events, ...data.events] }),
  ).toThrow("Duplicate");
  expect(() => historySnapshot({ ...data, title: "unexpected" })).toThrow();
});

test("simulated qBittorrent stalls count eligible time only and reset on progress", () => {
  const results = simulateRecovery();
  expect(results.noFirstByte.firstReplaceMinute).toBe(10);
  expect(results.noFurtherProgress.firstReplaceMinute).toBe(30);
  expect(results.interruptedPolling.firstReplaceMinute).toBe(71);
  expect(results.suspended.firstReplaceMinute).toBeNull();
  expect(results.progressBeforeDeadline).toMatchObject({
    final: "completed",
    firstReplaceMinute: null,
  });
});

test("one failed reading or a possible client outage cannot justify a source switch", () => {
  const results = simulateRecovery();
  expect(results.clientFailure).toMatchObject({
    final: "failed",
    firstReplaceMinute: null,
  });
  expect(results.missingFiles).toMatchObject({
    final: "missing",
    firstReplaceMinute: null,
  });
  expect(results.unconfirmedFailure.firstReplaceMinute).toBeNull();
  expect(results.confirmedFailure.firstReplaceMinute).toBe(1);
  expect(results.confirmedMissingFiles.firstReplaceMinute).toBe(1);
});
