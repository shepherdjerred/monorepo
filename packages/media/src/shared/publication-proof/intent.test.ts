import { describe, expect, test } from "vitest";
import {
  PublicationIntentSchema,
  hasCompleteDisjointPublicationCoverage,
} from "./intent.ts";
import {
  SERIES_PACK_PUBLICATION_BATCH_SIZE_V1,
  SeriesPackPublicationIntentV3Schema,
} from "#shared/acquisition/series-pack-publication-v1.ts";

const HASH = "a".repeat(64);
const IDENTITY = {
  device: "1",
  inode: "2",
  mtimeNs: "3",
  ctimeNs: "4",
  ancestors: [{ path: "tv", device: "1", inode: "1" }],
};

function makeEntry(
  mediaIds: string[],
  libraryKind: "movies" | "tv",
  index: number,
) {
  const assetId = crypto.randomUUID();
  const operationId = `op-${String(index)}`;
  const generations = Object.fromEntries(mediaIds.map((id) => [id, 0]));
  return {
    entry: {
      assetId,
      mediaIds,
      generations,
      libraryKind,
      downloadPath: `downloads/file-${String(index)}.mkv`,
      libraryPath: `Show/Season 01/file-${String(index)}.mkv`,
      checksum: HASH,
      sizeBytes: "1024",
      properties: {},
      operationId,
      previousAssetId: null,
      previousChecksum: null,
      previousVersion: null,
      previousSidecars: [],
      embeddedSubtitles: [],
    },
    entryHash: HASH,
    predecessor: null,
    originalGrant: null,
    participants: [
      {
        assetId,
        subtitleId: null,
        libraryKind,
        role: "staging" as const,
        physical: {
          state: "present" as const,
          root: "control" as const,
          path: `staging/${operationId}`,
          sha256: HASH,
          sizeBytes: "1024",
          identity: IDENTITY,
        },
      },
    ],
    journals: [
      {
        path: `journal/${operationId}.json`,
        raw: "{}",
        sha256: HASH,
        sizeBytes: "2",
        identity: IDENTITY,
      },
    ],
  };
}

function makeIntent(
  mediaIds: string[],
  coveredLists: string[][],
  libraryKind: "movies" | "tv" = "tv",
) {
  return {
    schemaVersion: 1 as const,
    transitionId: crypto.randomUUID(),
    attemptId: crypto.randomUUID(),
    operationId: crypto.randomUUID(),
    birthEpoch: 0 as const,
    filePlanHash: HASH,
    attemptSnapshotHash: HASH,
    mediaIds,
    entries: coveredLists.map((ids, index) =>
      makeEntry(ids, libraryKind, index),
    ),
  };
}

function makeSeriesPackIntent(mediaIds: string[], coveredLists: string[][]) {
  const base = makeIntent(mediaIds, coveredLists, "tv");
  const batchCount = Math.ceil(
    base.entries.length / SERIES_PACK_PUBLICATION_BATCH_SIZE_V1,
  );
  return {
    ...base,
    schemaVersion: 3 as const,
    seriesPackPublication: {
      schemaVersion: 1 as const,
      coordinatorOperationId: crypto.randomUUID(),
      stagingSeal: {
        operationId: crypto.randomUUID(),
        sealHash: HASH,
      },
      preparations: Array.from({ length: batchCount }, (_, batchIndex) => ({
        operationId: crypto.randomUUID(),
        batchIndex,
        preparedHash: HASH,
      })),
    },
  };
}

describe("hasCompleteDisjointPublicationCoverage", () => {
  test("accepts 24-of-60 cour subset and full season while rejecting duplicates and unknown IDs", () => {
    const season = Array.from({ length: 60 }, () => crypto.randomUUID());
    const cour1 = season.slice(0, 24);
    const first = season[0];
    if (first === undefined) throw new Error("Expected season episode ID");
    expect(
      hasCompleteDisjointPublicationCoverage({
        mediaIds: season,
        entries: cour1.map((id) => ({ entry: { mediaIds: [id] } })),
      }),
    ).toBe(true);
    expect(
      hasCompleteDisjointPublicationCoverage({
        mediaIds: season,
        entries: season.map((id) => ({ entry: { mediaIds: [id] } })),
      }),
    ).toBe(true);
    expect(
      hasCompleteDisjointPublicationCoverage({
        mediaIds: [first, first],
        entries: [{ entry: { mediaIds: [first] } }],
      }),
    ).toBe(false);
    expect(
      hasCompleteDisjointPublicationCoverage({
        mediaIds: season,
        entries: [
          { entry: { mediaIds: [first] } },
          { entry: { mediaIds: [first] } },
        ],
      }),
    ).toBe(false);
    expect(
      hasCompleteDisjointPublicationCoverage({
        mediaIds: season,
        entries: [
          ...cour1.map((id) => ({ entry: { mediaIds: [id] } })),
          { entry: { mediaIds: [crypto.randomUUID()] } },
        ],
      }),
    ).toBe(false);
  });

  test("requires exact 1-to-1 coverage for single-item attempts", () => {
    const movieId = crypto.randomUUID();
    const otherId = crypto.randomUUID();
    expect(
      hasCompleteDisjointPublicationCoverage({
        mediaIds: [movieId],
        entries: [{ entry: { mediaIds: [movieId] } }],
      }),
    ).toBe(true);
    expect(
      hasCompleteDisjointPublicationCoverage({
        mediaIds: [movieId],
        entries: [],
      }),
    ).toBe(false);
    expect(
      hasCompleteDisjointPublicationCoverage({
        mediaIds: [movieId],
        entries: [{ entry: { mediaIds: [otherId] } }],
      }),
    ).toBe(false);
    expect(
      hasCompleteDisjointPublicationCoverage({
        mediaIds: [movieId],
        entries: [{ entry: { mediaIds: [movieId, movieId] } }],
      }),
    ).toBe(false);
  });
});

describe("PublicationIntentSchema and SeriesPackPublicationIntentV3Schema", () => {
  test("accepts a 24-of-60 cour subset in PublicationIntentSchema", () => {
    const season = Array.from({ length: 60 }, () => crypto.randomUUID());
    const cour1 = season.slice(0, 24);
    const parsed = PublicationIntentSchema.safeParse(
      makeIntent(
        season,
        cour1.map((id) => [id]),
      ),
    );
    expect(parsed.success).toBe(true);
  });

  test("accepts a 24-of-60 cour subset in SeriesPackPublicationIntentV3Schema", () => {
    const season = Array.from({ length: 60 }, () => crypto.randomUUID());
    const cour1 = season.slice(0, 24);
    const parsed = SeriesPackPublicationIntentV3Schema.safeParse(
      makeSeriesPackIntent(
        season,
        cour1.map((id) => [id]),
      ),
    );
    expect(parsed.success).toBe(true);
  });

  test("enforces exact 1-to-1 coverage on single-item movie attempts and rejects duplicates or unknown IDs", () => {
    const movieId = crypto.randomUUID();
    const unknownId = crypto.randomUUID();
    expect(
      PublicationIntentSchema.safeParse(
        makeIntent([movieId], [[movieId]], "movies"),
      ).success,
    ).toBe(true);
    expect(
      PublicationIntentSchema.safeParse(
        makeIntent([movieId], [[unknownId]], "movies"),
      ).success,
    ).toBe(false);

    const season = Array.from({ length: 6 }, () => crypto.randomUUID());
    const first = season[0];
    if (first === undefined) throw new Error("Expected season episode ID");
    expect(
      PublicationIntentSchema.safeParse(makeIntent(season, [[first], [first]]))
        .success,
    ).toBe(false);
    expect(
      PublicationIntentSchema.safeParse(
        makeIntent(season, [[first], [unknownId]]),
      ).success,
    ).toBe(false);
    expect(
      PublicationIntentSchema.safeParse(makeIntent([first, first], [[first]]))
        .success,
    ).toBe(false);
    expect(
      SeriesPackPublicationIntentV3Schema.safeParse(
        makeSeriesPackIntent(season, [[first], [unknownId]]),
      ).success,
    ).toBe(false);
    expect(
      SeriesPackPublicationIntentV3Schema.safeParse(
        makeSeriesPackIntent(season, [[first], [first]]),
      ).success,
    ).toBe(false);
  });
});
