import { expect, test } from "vitest";
import type { MediaCapacityObservation } from "#generated/prisma/client.ts";
import { CAPACITY_SAMPLE_MAX_AGE_MS } from "#shared/capacity/contract.ts";
import {
  assertCapacityForDownload,
  CapacityUnavailableError,
  DEFAULT_DOWNLOAD_MIN_FLOOR_BYTES,
  DEFAULT_LIBRARY_MIN_FLOOR_BYTES,
  evaluateDownloadCapacity,
  type CapacityAdmissionClient,
  type CapacityMediaKind,
} from "./admission.ts";

const GIB = 1024n ** 3n;
const NOW = new Date("2026-12-28T12:00:00.000Z");

type MockAttempt = {
  id: string;
  releaseId: string;
  torrentId: string | null;
  state: string;
  mediaIds: string[];
  release: { attributes: Record<string, unknown> };
  torrent: { observation: unknown } | null;
};

type MockMedia = {
  id: string;
  kind: CapacityMediaKind;
};

function makeObservation(
  role: string,
  overrides: Partial<MediaCapacityObservation> = {},
): MediaCapacityObservation {
  return {
    role,
    outcome: "observed",
    reason: null,
    observedAt: new Date(NOW.getTime() - 60_000),
    completedAt: new Date(NOW.getTime() - 59_000),
    totalBytes: 1000n * GIB,
    availableBytes: 500n * GIB,
    ...overrides,
  };
}

function makeStoredTorrent(size: number, progress: number) {
  const hash = "a".repeat(40);
  return {
    torrent: {
      hash,
      infohash_v1: hash,
      infohash_v2: "",
      name: "Fixture.Release.1080p",
      state: progress >= 1 ? "uploading" : "downloading",
      category: "media",
      tags: "media-op,media-attempt",
      progress,
      ratio: { kind: "finite" as const, value: 0 },
      seeding_time: 0,
      size,
      save_path: "/downloads/media/attempt-1",
      content_path: "/downloads/media/attempt-1/file.mkv",
      ratio_limit: -1,
      seeding_time_limit: -1,
      inactive_seeding_time_limit: -1,
      max_ratio: -1,
      max_seeding_time: -1,
      max_inactive_seeding_time: -1,
      share_limit_action: "Stop",
      auto_tmm: false,
      force_start: false,
    },
    files: [],
  };
}

function makeReleaseAttributes(mediaIds: string[], sizeBytes: number) {
  return {
    mediaIds,
    identityConfidence: "exact",
    quality: "WEB-1080p",
    codec: "h264",
    audioLanguages: ["en"],
    sizeBytes,
    scoreTags: [],
  };
}

function createMockDb(input: {
  observations: MediaCapacityObservation[];
  attempts?: MockAttempt[];
  media?: MockMedia[];
}): CapacityAdmissionClient {
  const attempts = input.attempts ?? [];
  const media = input.media ?? [];
  return {
    mediaCapacityObservation: {
      findMany: (args) => {
        const roles = args.where.role.in;
        return Promise.resolve(
          input.observations.filter((row) => roles.includes(row.role)),
        );
      },
    },
    acquisitionAttempt: {
      findMany: (args) => {
        const states = args.where.state.in;
        const excludedId = args.where.id?.not;
        return Promise.resolve(
          attempts.filter(
            (attempt) =>
              states.includes(attempt.state) &&
              (excludedId === undefined || attempt.id !== excludedId),
          ),
        );
      },
    },
    mediaItem: {
      findMany: (args) => {
        const ids = args.where.id.in;
        return Promise.resolve(media.filter((item) => ids.includes(item.id)));
      },
    },
  };
}

test("admits movie and TV downloads when both volumes exceed release + reserve floor", async () => {
  const db = createMockDb({
    observations: [
      makeObservation("downloads", {
        totalBytes: 500n * GIB,
        availableBytes: 60n * GIB,
      }),
      makeObservation("movies", {
        totalBytes: 200n * GIB,
        availableBytes: 30n * GIB,
      }),
      makeObservation("tv", {
        totalBytes: 200n * GIB,
        availableBytes: 30n * GIB,
      }),
    ],
  });

  // 50 GiB min floor + 10 GiB release = 60 GiB exact on /downloads
  // 20 GiB min floor + 10 GiB release = 30 GiB exact on library
  await expect(
    evaluateDownloadCapacity(db, {
      mediaKind: "movie",
      releaseSizeBytes: 10n * GIB,
      now: NOW,
    }),
  ).resolves.toEqual({ ok: true });

  for (const kind of ["series", "season", "episode"] as const) {
    await expect(
      evaluateDownloadCapacity(db, {
        mediaKind: kind,
        releaseSizeBytes: 10n * GIB,
        now: NOW,
      }),
    ).resolves.toEqual({ ok: true });
  }

  // 1 byte over fails /downloads check first
  await expect(
    evaluateDownloadCapacity(db, {
      mediaKind: "movie",
      releaseSizeBytes: 10n * GIB + 1n,
      now: NOW,
    }),
  ).resolves.toEqual({
    ok: false,
    reason: "insufficient_download_capacity",
  });
});

test("uses 5% reserve floor when larger than fixed minimum floors", async () => {
  // 2000 GiB /downloads => 5% = 100 GiB > 50 GiB default
  // 1000 GiB /data/movies => 5% = 50 GiB > 20 GiB default
  const db = createMockDb({
    observations: [
      makeObservation("downloads", {
        totalBytes: 2000n * GIB,
        availableBytes: 109n * GIB,
      }),
      makeObservation("movies", {
        totalBytes: 1000n * GIB,
        availableBytes: 59n * GIB,
      }),
    ],
  });

  await expect(
    evaluateDownloadCapacity(db, {
      mediaKind: "movie",
      releaseSizeBytes: 10n * GIB,
      now: NOW,
    }),
  ).resolves.toEqual({
    ok: false,
    reason: "insufficient_download_capacity",
  });

  const dbLibraryTight = createMockDb({
    observations: [
      makeObservation("downloads", {
        totalBytes: 2000n * GIB,
        availableBytes: 200n * GIB,
      }),
      makeObservation("movies", {
        totalBytes: 1000n * GIB,
        availableBytes: 59n * GIB,
      }),
    ],
  });
  await expect(
    evaluateDownloadCapacity(dbLibraryTight, {
      mediaKind: "movie",
      releaseSizeBytes: 10n * GIB,
      now: NOW,
    }),
  ).resolves.toEqual({
    ok: false,
    reason: "insufficient_library_capacity",
  });

  // Respects explicit custom min floor overrides
  await expect(
    evaluateDownloadCapacity(dbLibraryTight, {
      mediaKind: "movie",
      releaseSizeBytes: 10n * GIB,
      now: NOW,
      libraryMinFloorBytes: 60n * GIB,
    }),
  ).resolves.toEqual({
    ok: false,
    reason: "insufficient_library_capacity",
  });
  expect(DEFAULT_DOWNLOAD_MIN_FLOOR_BYTES).toBe(50n * GIB);
  expect(DEFAULT_LIBRARY_MIN_FLOOR_BYTES).toBe(20n * GIB);
});

test("rejects missing, unavailable, stale, or future observations and ignores unrelated library roles", async () => {
  const missingDownloads = createMockDb({
    observations: [makeObservation("movies")],
  });
  await expect(
    evaluateDownloadCapacity(missingDownloads, {
      mediaKind: "movie",
      releaseSizeBytes: 1n * GIB,
      now: NOW,
    }),
  ).resolves.toEqual({
    ok: false,
    reason: "capacity_observation_unavailable",
  });

  const missingLibrary = createMockDb({
    observations: [makeObservation("downloads")],
  });
  await expect(
    evaluateDownloadCapacity(missingLibrary, {
      mediaKind: "episode",
      releaseSizeBytes: 1n * GIB,
      now: NOW,
    }),
  ).resolves.toEqual({
    ok: false,
    reason: "capacity_observation_unavailable",
  });

  const unavailable = createMockDb({
    observations: [
      makeObservation("downloads", {
        outcome: "unavailable",
        reason: "statfs_failed",
        observedAt: null,
        totalBytes: null,
        availableBytes: null,
      }),
      makeObservation("movies"),
    ],
  });
  await expect(
    evaluateDownloadCapacity(unavailable, {
      mediaKind: "movie",
      releaseSizeBytes: 1n * GIB,
      now: NOW,
    }),
  ).resolves.toEqual({
    ok: false,
    reason: "capacity_observation_unavailable",
  });

  const exactEdge = createMockDb({
    observations: [
      makeObservation("downloads", {
        observedAt: new Date(NOW.getTime() - CAPACITY_SAMPLE_MAX_AGE_MS),
      }),
      makeObservation("movies", {
        observedAt: new Date(NOW.getTime() - CAPACITY_SAMPLE_MAX_AGE_MS),
      }),
    ],
  });
  await expect(
    evaluateDownloadCapacity(exactEdge, {
      mediaKind: "movie",
      releaseSizeBytes: 1n * GIB,
      now: NOW,
    }),
  ).resolves.toEqual({ ok: true });

  const stale = createMockDb({
    observations: [
      makeObservation("downloads", {
        observedAt: new Date(NOW.getTime() - CAPACITY_SAMPLE_MAX_AGE_MS - 1),
      }),
      makeObservation("movies"),
    ],
  });
  await expect(
    evaluateDownloadCapacity(stale, {
      mediaKind: "movie",
      releaseSizeBytes: 1n * GIB,
      now: NOW,
    }),
  ).resolves.toEqual({
    ok: false,
    reason: "capacity_observation_unavailable",
  });

  const future = createMockDb({
    observations: [
      makeObservation("downloads", {
        observedAt: new Date(NOW.getTime() + 1000),
      }),
      makeObservation("movies"),
    ],
  });
  await expect(
    evaluateDownloadCapacity(future, {
      mediaKind: "movie",
      releaseSizeBytes: 1n * GIB,
      now: NOW,
    }),
  ).resolves.toEqual({
    ok: false,
    reason: "capacity_observation_unavailable",
  });

  // Unrelated "tv" observation being stale does not block a movie download
  const unrelatedStale = createMockDb({
    observations: [
      makeObservation("downloads"),
      makeObservation("movies"),
      makeObservation("tv", {
        observedAt: new Date(NOW.getTime() - CAPACITY_SAMPLE_MAX_AGE_MS - 1),
      }),
    ],
  });
  await expect(
    evaluateDownloadCapacity(unrelatedStale, {
      mediaKind: "movie",
      releaseSizeBytes: 1n * GIB,
      now: NOW,
    }),
  ).resolves.toEqual({ ok: true });
});

test("accounts for reserved, partially-downloaded (progress 0.6), ready/validating, and deduplicated multi-episode pack bytes", async () => {
  const tenGib = Number(10n * GIB);
  const twentyGib = Number(20n * GIB);
  const fifteenGib = Number(15n * GIB);
  // In-flight breakdown:
  // 1. Reserved movie (10 GiB): /downloads += 10 GiB, movies += 10 GiB
  // 2. Downloading movie at 60% of 20 GiB: /downloads += 8 GiB, movies += 20 GiB
  // 3. Two attempts sharing same multi-episode TV pack releaseId (15 GiB, reserved):
  //    deduplicated -> /downloads += 15 GiB, tv += 15 GiB (movies += 0)
  // 4. Ready movie (10 GiB): /downloads += 0 (already written!), movies += 10 GiB
  // 5. Completed movie (100 GiB): ignored
  // Totals for movie candidate:
  //   inFlightDownloadBytes = 10 + 8 + 15 = 33 GiB
  //   inFlightMoviesBytes   = 10 + 20 + 10 = 40 GiB
  const attempts: MockAttempt[] = [
    {
      id: "att-reserved-movie",
      releaseId: "rel-reserved-movie",
      torrentId: null,
      state: "reserved",
      mediaIds: ["movie-1"],
      release: { attributes: makeReleaseAttributes(["movie-1"], tenGib) },
      torrent: null,
    },
    {
      id: "att-partial-movie",
      releaseId: "rel-partial-movie",
      torrentId: "tor-partial",
      state: "downloading",
      mediaIds: ["movie-2"],
      release: { attributes: makeReleaseAttributes(["movie-2"], twentyGib) },
      torrent: { observation: makeStoredTorrent(twentyGib, 0.6) },
    },
    {
      id: "att-pack-ep1",
      releaseId: "rel-tv-pack",
      torrentId: null,
      state: "reserved",
      mediaIds: ["ep-1", "ep-2"],
      release: {
        attributes: makeReleaseAttributes(["ep-1", "ep-2"], fifteenGib),
      },
      torrent: null,
    },
    {
      id: "att-pack-ep2",
      releaseId: "rel-tv-pack",
      torrentId: null,
      state: "reserved",
      mediaIds: ["ep-1", "ep-2"],
      release: {
        attributes: makeReleaseAttributes(["ep-1", "ep-2"], fifteenGib),
      },
      torrent: null,
    },
    {
      id: "att-ready-movie",
      releaseId: "rel-ready-movie",
      torrentId: "tor-ready",
      state: "ready",
      mediaIds: ["movie-3"],
      release: { attributes: makeReleaseAttributes(["movie-3"], tenGib) },
      torrent: { observation: makeStoredTorrent(tenGib, 1) },
    },
    {
      id: "att-completed",
      releaseId: "rel-completed",
      torrentId: "tor-done",
      state: "completed",
      mediaIds: ["movie-4"],
      release: {
        attributes: makeReleaseAttributes(["movie-4"], Number(100n * GIB)),
      },
      torrent: null,
    },
  ];
  const media: MockMedia[] = [
    { id: "movie-1", kind: "movie" },
    { id: "movie-2", kind: "movie" },
    { id: "movie-3", kind: "movie" },
    { id: "movie-4", kind: "movie" },
    { id: "ep-1", kind: "episode" },
    { id: "ep-2", kind: "episode" },
  ];

  // Exact /downloads fit: floor 50 + inFlight 33 + new 5 = 88 GiB
  // Exact /data/movies fit: floor 20 + inFlight 40 + new 5 = 65 GiB
  const exactDb = createMockDb({
    observations: [
      makeObservation("downloads", {
        totalBytes: 500n * GIB,
        availableBytes: 88n * GIB,
      }),
      makeObservation("movies", {
        totalBytes: 200n * GIB,
        availableBytes: 65n * GIB,
      }),
    ],
    attempts,
    media,
  });
  await expect(
    evaluateDownloadCapacity(exactDb, {
      mediaKind: "movie",
      releaseSizeBytes: 5n * GIB,
      now: NOW,
    }),
  ).resolves.toEqual({ ok: true });

  // 1 byte less on /downloads fails with insufficient_download_capacity
  const tightDownloads = createMockDb({
    observations: [
      makeObservation("downloads", {
        totalBytes: 500n * GIB,
        availableBytes: 88n * GIB - 1n,
      }),
      makeObservation("movies", {
        totalBytes: 200n * GIB,
        availableBytes: 65n * GIB,
      }),
    ],
    attempts,
    media,
  });
  await expect(
    evaluateDownloadCapacity(tightDownloads, {
      mediaKind: "movie",
      releaseSizeBytes: 5n * GIB,
      now: NOW,
    }),
  ).resolves.toEqual({
    ok: false,
    reason: "insufficient_download_capacity",
  });

  // 1 byte less on /data/movies fails with insufficient_library_capacity
  const tightMovies = createMockDb({
    observations: [
      makeObservation("downloads", {
        totalBytes: 500n * GIB,
        availableBytes: 88n * GIB,
      }),
      makeObservation("movies", {
        totalBytes: 200n * GIB,
        availableBytes: 65n * GIB - 1n,
      }),
    ],
    attempts,
    media,
  });
  await expect(
    evaluateDownloadCapacity(tightMovies, {
      mediaKind: "movie",
      releaseSizeBytes: 5n * GIB,
      now: NOW,
    }),
  ).resolves.toEqual({
    ok: false,
    reason: "insufficient_library_capacity",
  });
});

test("deduplicates attempts sharing a torrentId and handles unresolved magnet size=0 conservatively", async () => {
  const tenGib = Number(10n * GIB);
  const db = createMockDb({
    observations: [
      makeObservation("downloads", {
        totalBytes: 500n * GIB,
        availableBytes: 75n * GIB,
      }),
      makeObservation("tv", {
        totalBytes: 200n * GIB,
        availableBytes: 45n * GIB,
      }),
    ],
    attempts: [
      {
        id: "att-1",
        releaseId: "rel-a",
        torrentId: "shared-torrent",
        state: "downloading",
        mediaIds: ["ep-1"],
        release: { attributes: makeReleaseAttributes(["ep-1"], tenGib) },
        torrent: { observation: makeStoredTorrent(0, 0) },
      },
      {
        id: "att-2",
        releaseId: "rel-b",
        torrentId: "shared-torrent",
        state: "downloading",
        mediaIds: ["ep-2"],
        release: { attributes: makeReleaseAttributes(["ep-2"], tenGib) },
        torrent: { observation: makeStoredTorrent(0, 0) },
      },
    ],
    media: [
      { id: "ep-1", kind: "episode" },
      { id: "ep-2", kind: "episode" },
    ],
  });

  // Unresolved magnet (size=0) falls back to full 10 GiB, deduped once by torrentId:
  // /downloads: 75 - 10 = 65 >= 15 + 50 => ok
  // /data/tv:   45 - 10 = 35 >= 15 + 20 => ok
  await expect(
    evaluateDownloadCapacity(db, {
      mediaKind: "episode",
      releaseSizeBytes: 15n * GIB,
      now: NOW,
    }),
  ).resolves.toEqual({ ok: true });

  // 1 byte more fails (proves size=0 was NOT counted as 0!)
  await expect(
    evaluateDownloadCapacity(db, {
      mediaKind: "episode",
      releaseSizeBytes: 15n * GIB + 1n,
      now: NOW,
    }),
  ).resolves.toEqual({
    ok: false,
    reason: "insufficient_download_capacity",
  });
});

test("excludes excludeAttemptId at submit time and assertCapacityForDownload throws CapacityUnavailableError", async () => {
  const tenGib = Number(10n * GIB);
  const db = createMockDb({
    observations: [
      makeObservation("downloads", {
        totalBytes: 500n * GIB,
        availableBytes: 60n * GIB,
      }),
      makeObservation("movies", {
        totalBytes: 200n * GIB,
        availableBytes: 30n * GIB,
      }),
    ],
    attempts: [
      {
        id: "self-attempt",
        releaseId: "rel-self",
        torrentId: null,
        state: "reserved",
        mediaIds: ["movie-1"],
        release: { attributes: makeReleaseAttributes(["movie-1"], tenGib) },
        torrent: null,
      },
    ],
    media: [{ id: "movie-1", kind: "movie" }],
  });

  // Without excludeAttemptId, self-attempt is double-counted and rejected
  await expect(
    assertCapacityForDownload(db, {
      mediaKind: "movie",
      releaseSizeBytes: 10n * GIB,
      now: NOW,
    }),
  ).rejects.toThrow(CapacityUnavailableError);

  await expect(
    assertCapacityForDownload(db, {
      mediaKind: "movie",
      releaseSizeBytes: 10n * GIB,
      now: NOW,
    }),
  ).rejects.toMatchObject({ reason: "insufficient_download_capacity" });

  // With excludeAttemptId, self-attempt is excluded and admitted
  await expect(
    evaluateDownloadCapacity(db, {
      mediaKind: "movie",
      releaseSizeBytes: 10n * GIB,
      excludeAttemptId: "self-attempt",
      now: NOW,
    }),
  ).resolves.toEqual({ ok: true });
});
