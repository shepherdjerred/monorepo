import { describe, expect, test, vi } from "vitest";
import { IntegrationError } from "#integrations/http.ts";
import {
  VARIANT_SUGGESTION_TTL_MS,
  createTrackerVariantSearcher,
  extractVariantSuggestionsFromReleases,
  getCatalogVariantSuggestions,
  type TrackerReleaseSample,
  type VariantSuggestionCacheStore,
} from "./suggestions.ts";

type StoredSuggestion = {
  id: string;
  kind: string;
  tmdbId: number;
  suggestions: unknown;
  scannedAt: Date;
  expiresAt: Date;
};

function suggestionKeyOf(kind: string, tmdbId: number) {
  return `${kind}:${String(tmdbId)}`;
}

function createInMemorySuggestionDb() {
  const rows = new Map<string, StoredSuggestion>();
  const db: VariantSuggestionCacheStore = {
    catalogVariantSuggestion: {
      findUnique: ({ where }) =>
        Promise.resolve(
          rows.get(
            suggestionKeyOf(where.kind_tmdbId.kind, where.kind_tmdbId.tmdbId),
          ) ?? null,
        ),
      upsert: ({ where, create, update }) => {
        const key = suggestionKeyOf(
          where.kind_tmdbId.kind,
          where.kind_tmdbId.tmdbId,
        );
        const existing = rows.get(key);
        const saved: StoredSuggestion =
          existing === undefined
            ? { id: `row-${key}`, ...create }
            : { ...existing, ...update };
        rows.set(key, saved);
        return Promise.resolve(saved);
      },
    },
  };
  return { db, rows };
}

describe("extractVariantSuggestionsFromReleases", () => {
  test("clusters recurring movie cuts with release counts, trackers, and Plex edition labels", () => {
    const releases: TrackerReleaseSample[] = [
      {
        title: "Blade.Runner.1982.Final.Cut.2160p.UHD.BluRay.REMUX",
        providerId: "privatehd",
      },
      {
        title: "Blade.Runner.1982.The.Final.Cut.1080p.BluRay.x264",
        providerId: "knaben",
      },
      {
        title: "Blade Runner (1982) Director's Cut 1080p BluRay",
        providerId: "knaben",
      },
      {
        title: "Blade.Runner.1982.Theatrical.Cut.1080p.WEB-DL",
        providerId: "thepiratebay",
      },
      {
        title: "Blade Runner (1982) {edition-Workprint} 1080p",
        providerId: "privatehd",
      },
      {
        title: "Blade.Runner.1982.1080p.BluRay.x265",
        providerId: "knaben",
      },
    ];

    const suggestions = extractVariantSuggestionsFromReleases(releases, {
      kind: "movie",
    });

    expect(suggestions).toEqual([
      {
        label: "Final Cut",
        sampleTitle: "Blade.Runner.1982.Final.Cut.2160p.UHD.BluRay.REMUX",
        releaseCount: 2,
        trackers: ["knaben", "privatehd"],
        plexEditionLabel: "Final Cut",
      },
      {
        label: "Director's Cut",
        sampleTitle: "Blade Runner (1982) Director's Cut 1080p BluRay",
        releaseCount: 1,
        trackers: ["knaben"],
        plexEditionLabel: "Director's Cut",
      },
      {
        label: "Theatrical",
        sampleTitle: "Blade.Runner.1982.Theatrical.Cut.1080p.WEB-DL",
        releaseCount: 1,
        trackers: ["thepiratebay"],
        plexEditionLabel: "Theatrical",
      },
      {
        label: "Workprint",
        sampleTitle: "Blade Runner (1982) {edition-Workprint} 1080p",
        releaseCount: 1,
        trackers: ["privatehd"],
        plexEditionLabel: "Workprint",
      },
    ]);
  });

  test("extracts TV variants like Peacock Superfan without double-counting and omits plexEditionLabel", () => {
    const releases: TrackerReleaseSample[] = [
      {
        title: "The.Office.US.S01.Peacock.Superfan.1080p.WEB-DL",
        providerId: "knaben",
      },
      {
        title: "The.Office.US.S02.Peacock.Superfan.1080p.WEB-DL",
        providerId: "privatehd",
      },
      {
        title: "The.Office.US.S03.Extended.1080p.BluRay",
        providerId: "knaben",
      },
    ];

    const suggestions = extractVariantSuggestionsFromReleases(releases, {
      kind: "series",
    });

    expect(suggestions).toEqual([
      {
        label: "Peacock Superfan",
        sampleTitle: "The.Office.US.S01.Peacock.Superfan.1080p.WEB-DL",
        releaseCount: 2,
        trackers: ["knaben", "privatehd"],
        plexEditionLabel: null,
      },
      {
        label: "Extended",
        sampleTitle: "The.Office.US.S03.Extended.1080p.BluRay",
        releaseCount: 1,
        trackers: ["knaben"],
        plexEditionLabel: null,
      },
    ]);
  });
});

describe("getCatalogVariantSuggestions", () => {
  test("caches suggestions for 7 days, serves cache hits without tracker queries, and refreshes on expiry", async () => {
    const { db } = createInMemorySuggestionDb();
    let clock = new Date("2026-12-01T00:00:00.000Z");
    const searchTrackers = vi.fn<
      () => Promise<readonly TrackerReleaseSample[]>
    >(() =>
      Promise.resolve([
        {
          title: "Dune.Part.Two.2024.IMAX.2160p.WEB-DL",
          providerId: "privatehd",
        },
      ]),
    );

    const first = await getCatalogVariantSuggestions({
      db,
      searchTrackers,
      kind: "movie",
      tmdbId: 693_134,
      title: "Dune: Part Two",
      year: 2024,
      now: () => clock,
    });
    expect(first.cached).toBe(false);
    expect(first.suggestions).toHaveLength(1);
    expect(first.suggestions[0]?.label).toBe("IMAX");
    expect(searchTrackers).toHaveBeenCalledTimes(1);

    // Within 7-day TTL: cache hit, 0 tracker calls.
    clock = new Date(clock.getTime() + VARIANT_SUGGESTION_TTL_MS - 60_000);
    const second = await getCatalogVariantSuggestions({
      db,
      searchTrackers,
      kind: "movie",
      tmdbId: 693_134,
      title: "Dune: Part Two",
      year: 2024,
      now: () => clock,
    });
    expect(second.cached).toBe(true);
    expect(second.suggestions).toEqual(first.suggestions);
    expect(searchTrackers).toHaveBeenCalledTimes(1);

    // After 7-day TTL: refreshes lazily.
    clock = new Date(clock.getTime() + 120_000);
    const third = await getCatalogVariantSuggestions({
      db,
      searchTrackers,
      kind: "movie",
      tmdbId: 693_134,
      title: "Dune: Part Two",
      year: 2024,
      now: () => clock,
    });
    expect(third.cached).toBe(false);
    expect(searchTrackers).toHaveBeenCalledTimes(2);
  });

  test("falls back gracefully to empty suggestions without poisoning cache when tracker search fails", async () => {
    const { db, rows } = createInMemorySuggestionDb();
    const searchTrackers = vi.fn(() =>
      Promise.reject(new Error("tracker timeout")),
    );

    const result = await getCatalogVariantSuggestions({
      db,
      searchTrackers,
      kind: "series",
      tmdbId: 2316,
      title: "The Office",
      year: 2005,
    });

    expect(result.cached).toBe(false);
    expect(result.suggestions).toEqual([]);
    expect(rows.size).toBe(0);
  });

  test("coalesces concurrent misses per (kind, tmdbId) into one tracker search and DB write", async () => {
    const { db, rows } = createInMemorySuggestionDb();
    const upsertSpy = vi.spyOn(db.catalogVariantSuggestion, "upsert");
    const pending = Promise.withResolvers<readonly TrackerReleaseSample[]>();
    const searchTrackers = vi.fn(() => pending.promise);

    const calls = [
      getCatalogVariantSuggestions({
        db,
        searchTrackers,
        kind: "movie",
        tmdbId: 42,
        title: "Blade Runner",
        year: 1982,
      }),
      getCatalogVariantSuggestions({
        db,
        searchTrackers,
        kind: "movie",
        tmdbId: 42,
        title: "Blade Runner",
        year: 1982,
      }),
      getCatalogVariantSuggestions({
        db,
        searchTrackers,
        kind: "movie",
        tmdbId: 42,
        title: "Blade Runner",
        year: 1982,
      }),
    ];
    pending.resolve([
      { title: "Blade.Runner.1982.Final.Cut.1080p", providerId: "privatehd" },
    ]);
    const results = await Promise.all(calls);
    expect(searchTrackers).toHaveBeenCalledTimes(1);
    expect(upsertSpy).toHaveBeenCalledTimes(1);
    expect(rows.size).toBe(1);
    expect(
      results.every((res) => res.suggestions[0]?.label === "Final Cut"),
    ).toBe(true);
  });
});

describe("createTrackerVariantSearcher", () => {
  test("queries enabled trackers in parallel and skips 7d DB cache when all trackers fail", async () => {
    const started: string[] = [];
    const gateA = Promise.withResolvers<undefined>();
    const gateB = Promise.withResolvers<undefined>();
    const db: Parameters<typeof createTrackerVariantSearcher>[0] = {
      mediaProvider: {
        findMany: vi.fn(() =>
          Promise.resolve([{ id: "knaben" }, { id: "privatehd" }]),
        ),
      },
    };
    let failAll = false;
    const providers: Parameters<typeof createTrackerVariantSearcher>[1] = {
      withProvider: vi.fn(async (id, run) => {
        started.push(id);
        return run({
          search: async () => {
            if (id === "privatehd") await gateA.promise;
            if (id === "knaben") await gateB.promise;
            if (failAll) throw new IntegrationError(id, "unavailable", 503);
            return [
              {
                id: `${String(id)}-1`,
                providerId: id,
                title: `Movie 2024 IMAX (${String(id)})`,
                downloadUrl: "https://tracker.invalid/1",
                sizeBytes: 1_000_000,
                seeders: 10,
                leechers: 0,
                freeleech: false,
                internal: false,
              },
            ];
          },
          downloadTorrent: () =>
            Promise.reject(new Error("Unused downloadTorrent")),
        });
      }),
    };

    const searchTrackers = createTrackerVariantSearcher(db, providers);
    const pending = searchTrackers({
      kind: "movie",
      tmdbId: 100,
      title: "Movie",
      year: 2024,
    });
    for (let tick = 0; tick < 5 && started.length < 2; tick += 1)
      await Promise.resolve();
    // Both trackers started concurrently before either gate resolved.
    expect(started.toSorted()).toEqual(["knaben", "privatehd"]);
    gateA.resolve(undefined);
    gateB.resolve(undefined);
    const samples = await pending;
    expect(samples).toHaveLength(2);

    // When all enabled trackers fail with IntegrationError, searcher throws so
    // getCatalogVariantSuggestions does NOT poison the 7d DB cache.
    failAll = true;
    const { db: cacheDb, rows } = createInMemorySuggestionDb();
    const failed = await getCatalogVariantSuggestions({
      db: cacheDb,
      searchTrackers,
      kind: "movie",
      tmdbId: 101,
      title: "Down Movie",
      year: 2024,
    });
    expect(failed.cached).toBe(false);
    expect(failed.suggestions).toEqual([]);
    expect(rows.size).toBe(0);
  });
});
