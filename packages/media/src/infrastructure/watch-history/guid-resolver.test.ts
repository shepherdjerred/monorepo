import { describe, expect, it, vi } from "vitest";
import {
  createPlexGuidResolver,
  parseDirectTmdbGuid,
  parsePlexCloudGuid,
  type GuidFetcher,
  type GuidIdentityDb,
} from "./guid-resolver.ts";
import { parsePlexSettingsRows, parseTautulliHistoryRows } from "./parsers.ts";

type StoredIdentity = {
  plexGuid: string;
  kind: string;
  tmdbId: number;
  title: string;
  year: number | null;
  posterPath: string | null;
  resolvedAt: Date;
};

function requestUrl(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.toString() : input.url;
}

function createInMemoryIdentityStore(): {
  store: Map<string, StoredIdentity>;
  db: GuidIdentityDb;
} {
  const store = new Map<string, StoredIdentity>();
  const db: GuidIdentityDb = {
    plexGuidIdentity: {
      findUnique: vi.fn((args) =>
        Promise.resolve(store.get(args.where.plexGuid) ?? null),
      ),
      upsert: vi.fn((args) => {
        const existing = store.get(args.where.plexGuid);
        const next: StoredIdentity =
          existing === undefined
            ? { ...args.create, resolvedAt: new Date() }
            : { ...existing, ...args.update, resolvedAt: new Date() };
        store.set(args.where.plexGuid, next);
        return Promise.resolve(next);
      }),
    },
  };
  return { store, db };
}

describe("GUID parsing", () => {
  it("parses direct TMDB and legacy Plex TMDB agent GUIDs without network", () => {
    expect(parseDirectTmdbGuid("tmdb://1396", "series")).toEqual({
      kind: "series",
      tmdbId: 1396,
    });
    expect(parseDirectTmdbGuid("tmdb://movie/603")).toEqual({
      kind: "movie",
      tmdbId: 603,
    });
    expect(parseDirectTmdbGuid("tmdb://show/1396")).toEqual({
      kind: "series",
      tmdbId: 1396,
    });
    expect(
      parseDirectTmdbGuid(
        "com.plexapp.agents.themoviedb://1396?lang=en",
        "series",
      ),
    ).toEqual({
      kind: "series",
      tmdbId: 1396,
    });
    expect(
      parseDirectTmdbGuid("com.plexapp.agents.themoviedb://1396/5/14?lang=en"),
    ).toEqual({
      kind: "series",
      tmdbId: 1396,
    });
    expect(
      parseDirectTmdbGuid("plex://movie/5d776825880197001ec9038e"),
    ).toBeNull();
    expect(parseDirectTmdbGuid("imdb://tt0903747")).toBeNull();
  });

  it("parses Plex cloud GUIDs", () => {
    expect(parsePlexCloudGuid("plex://movie/5d776825880197001ec9038e")).toEqual(
      {
        plexType: "movie",
        ratingKey: "5d776825880197001ec9038e",
      },
    );
    expect(parsePlexCloudGuid("plex://show/5d9c086c46115600200aa2fe")).toEqual({
      plexType: "show",
      ratingKey: "5d9c086c46115600200aa2fe",
    });
    expect(
      parsePlexCloudGuid("plex://episode/5d9c0c80705e7a001e6e60a9"),
    ).toEqual({
      plexType: "episode",
      ratingKey: "5d9c0c80705e7a001e6e60a9",
    });
    expect(parsePlexCloudGuid("tmdb://1396")).toBeNull();
  });
});

describe("createPlexGuidResolver", () => {
  it("resolves direct TMDB GUIDs with zero network calls and persists them", async () => {
    const { db, store } = createInMemoryIdentityStore();
    const fetcher = vi.fn<GuidFetcher>();
    const resolve = createPlexGuidResolver(db, { fetcher });

    const resolved = await resolve("com.plexapp.agents.themoviedb://1396", {
      kind: "series",
      title: "Breaking Bad",
      year: 2008,
      posterPath: "/ggFHVNu6YYI5L9pCfOacjizRGt.jpg",
    });

    expect(fetcher).not.toHaveBeenCalled();
    expect(resolved).toEqual({
      plexGuid: "com.plexapp.agents.themoviedb://1396",
      kind: "series",
      tmdbId: 1396,
      title: "Breaking Bad",
      year: 2008,
      posterPath: "/ggFHVNu6YYI5L9pCfOacjizRGt.jpg",
    });
    expect(store.has("com.plexapp.agents.themoviedb://1396")).toBe(true);
  });

  it("resolves plex:// movie and episode GUIDs via cloud metadata and caches results", async () => {
    const { db } = createInMemoryIdentityStore();
    const fetcher = vi.fn<GuidFetcher>((input) => {
      const target = requestUrl(input);
      if (target.endsWith("/movieKey123")) {
        return Promise.resolve(
          Response.json({
            MediaContainer: {
              Metadata: [
                {
                  type: "movie",
                  title: "Dune: Part Two",
                  year: 2024,
                  Guid: [{ id: "imdb://tt15239678" }, { id: "tmdb://693134" }],
                },
              ],
            },
          }),
        );
      }
      if (target.endsWith("/epKey999")) {
        return Promise.resolve(
          Response.json({
            MediaContainer: {
              Metadata: [
                {
                  type: "episode",
                  title: "Ozymandias",
                  grandparentTitle: "Breaking Bad",
                  grandparentGuid: "plex://show/showKey1396",
                },
              ],
            },
          }),
        );
      }
      if (target.endsWith("/showKey1396")) {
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
      return Promise.resolve(new Response("Not found", { status: 404 }));
    });

    const resolve = createPlexGuidResolver(db, {
      plexToken: "tok-test",
      fetcher,
      fetchTmdbPoster: (_kind, tmdbId) =>
        Promise.resolve(`/${String(tmdbId)}.jpg`),
    });

    const movie = await resolve("plex://movie/movieKey123");
    expect(movie).toEqual({
      plexGuid: "plex://movie/movieKey123",
      kind: "movie",
      tmdbId: 693_134,
      title: "Dune: Part Two",
      year: 2024,
      posterPath: "/693134.jpg",
    });

    expect(await resolve("plex://movie/movieKey123")).toEqual(movie);
    expect(fetcher).toHaveBeenCalledTimes(1);

    const episode = await resolve("plex://episode/epKey999");
    expect(episode).toEqual({
      plexGuid: "plex://episode/epKey999",
      kind: "series",
      tmdbId: 1396,
      title: "Breaking Bad",
      year: 2008,
      posterPath: "/1396.jpg",
    });
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(await resolve("plex://movie/missing")).toBeNull();
  });

  it("supports a lazy async plexToken provider for Plex Cloud metadata lookups", async () => {
    const { db } = createInMemoryIdentityStore();
    let seenToken: string | undefined;
    const fetcher = vi.fn(
      (_input: string | URL | Request, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        seenToken = headers.get("X-Plex-Token") ?? undefined;
        return Promise.resolve(
          Response.json({
            MediaContainer: {
              Metadata: [
                {
                  type: "movie",
                  title: "Shrek 2",
                  year: 2004,
                  Guid: [{ id: "tmdb://809" }],
                },
              ],
            },
          }),
        );
      },
    );
    const resolve = createPlexGuidResolver(db, {
      plexToken: () => Promise.resolve("lazy-owner-token"),
      fetcher,
    });
    const resolved = await resolve("plex://movie/shrek2");
    expect(resolved?.tmdbId).toBe(809);
    expect(seenToken).toBe("lazy-owner-token");
  });
});

describe("pure history row parsers", () => {
  it("parses Plex metadata_item_settings rows and skips unwatched rows", () => {
    const entries = parsePlexSettingsRows(
      [
        {
          id: 101,
          account_id: 1,
          guid: "plex://movie/5d776825880197001ec9038e",
          view_count: 2,
          last_viewed_at: 1_710_000_000,
          title: "Dune: Part Two",
          year: 2024,
          media_type: 1,
        },
        {
          id: 102,
          account_id: 1,
          guid: "plex://episode/ep1",
          grandparent_guid: "plex://show/bb",
          view_count: 1,
          last_viewed_at: "2024-03-19T04:40:00.000Z",
          title: "Felina",
          grandparent_title: "Breaking Bad",
          media_type: 4,
          parent_index: 5,
          index: 16,
        },
        {
          id: 103,
          account_id: 1,
          guid: "plex://movie/unwatched",
          view_count: 0,
          last_viewed_at: 1_710_000_000,
          title: "Never Watched",
          media_type: 1,
        },
      ],
      { serverMachineId: "srv-1" },
    );

    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      source: "plex",
      viewSource: "last_watched",
      sourceViewId: 101,
      serverMachineId: "srv-1",
      serverAccountId: "1",
      kind: "movie",
      title: "Dune: Part Two",
      viewCount: 2,
    });
    expect(entries[1]).toMatchObject({
      kind: "episode",
      seriesGuid: "plex://show/bb",
      seriesTitle: "Breaking Bad",
      seasonNumber: 5,
      episodeNumber: 16,
    });
  });

  it("parses Tautulli session_history rows with optional completion threshold", () => {
    const entries = parseTautulliHistoryRows(
      [
        {
          id: 5001,
          user_id: 42,
          started: 1_740_000_000,
          stopped: 1_740_003_600,
          percent_complete: 95,
          media_type: "episode",
          title: "Ozymandias",
          grandparent_title: "Breaking Bad",
          guid: "plex://episode/ep14",
          grandparent_guid: "plex://show/bb",
          parent_media_index: 5,
          media_index: 14,
        },
        {
          id: 5002,
          user_id: 42,
          started: 1_740_005_000,
          stopped: 1_740_005_100,
          percent_complete: 10,
          media_type: "movie",
          full_title: "Aborted Movie",
          guid: "tmdb://603",
        },
      ],
      { serverMachineId: "srv-1", minPercentComplete: 80 },
    );

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      source: "tautulli",
      viewSource: "view",
      sourceViewId: 5001,
      serverAccountId: "42",
      kind: "episode",
      title: "Ozymandias",
      seriesTitle: "Breaking Bad",
      seriesGuid: "plex://show/bb",
      seasonNumber: 5,
      episodeNumber: 14,
    });
  });
});
