import { Database } from "bun:sqlite";
import { describe, expect, test, vi } from "vitest";
import {
  aiCoverBadge,
  parseSongTitle,
  SongArtwork,
  SongArtworkCache,
} from "@shepherdjerred/streambot/music/song-artwork.ts";
import { MusicCatalog } from "@shepherdjerred/streambot/music/catalog.ts";
import { MusicError } from "@shepherdjerred/streambot/music/errors.ts";

const GROUP = "aa997ea0-2936-40bd-884d-3af8a0e064dc";
const OTHER_GROUP = "11111111-2936-40bd-884d-3af8a0e064dc";
const DAY = 24 * 60 * 60_000;

describe("parseSongTitle", () => {
  test.each([
    [
      "Mariah Carey - All I Want for Christmas Is You (Plankton Cover",
      {
        artist: "Mariah Carey",
        title: "All I Want for Christmas Is You",
        cover: { character: "Plankton" },
      },
    ],
    [
      "Mariah Carey - All I Want for Christmas Is You (Plankton Cover)",
      {
        artist: "Mariah Carey",
        title: "All I Want for Christmas Is You",
        cover: { character: "Plankton" },
      },
    ],
    [
      "Daft Punk – Get Lucky (Official Audio) ft. Pharrell Williams",
      { artist: "Daft Punk", title: "Get Lucky" },
    ],
    [
      "Daft Punk — Get Lucky [Spongebob AI Cover]",
      {
        artist: "Daft Punk",
        title: "Get Lucky",
        cover: { character: "Spongebob" },
      },
    ],
    [
      "Queen - Bohemian Rhapsody (AI Cover) | Lyrics",
      {
        artist: "Queen",
        title: "Bohemian Rhapsody",
        cover: { character: "AI" },
      },
    ],
    [
      'Adele feat. Someone - "Hello" (Official Music Video)',
      { artist: "Adele", title: "Hello" },
    ],
  ])("%s", (raw, expected) => {
    expect(parseSongTitle(raw)).toEqual(expected);
  });

  test("style covers are people playing, not an imitated voice", () => {
    expect(
      parseSongTitle("Adele - Hello (Piano Cover)")?.cover,
    ).toBeUndefined();
    expect(parseSongTitle("Adele - Hello (cover)")?.cover).toBeUndefined();
    expect(aiCoverBadge("Adele - Hello (Acoustic Cover)")).toBeUndefined();
  });

  test("titles without an artist dash are not songs", () => {
    expect(parseSongTitle("Khruangbin live at the Tiny Desk")).toBeNull();
    expect(parseSongTitle(" - Title")).toBeNull();
  });

  test("the badge names the imitated voice", () => {
    expect(
      aiCoverBadge(
        "Mariah Carey - All I Want for Christmas Is You (Plankton Cover",
      ),
    ).toEqual({ kind: "ai-cover", label: "Plankton" });
    expect(aiCoverBadge("Daft Punk - Get Lucky")).toBeUndefined();
    expect(aiCoverBadge(undefined)).toBeUndefined();
  });
});

describe("SongArtworkCache", () => {
  test("positive results last 30 days and negative results 7", () => {
    let now = 1_000_000;
    const cache = new SongArtworkCache(new Database(":memory:"), () => now);
    cache.write("hit", GROUP);
    cache.write("miss", null);
    expect(cache.read("hit")).toEqual({ kind: "hit", releaseGroup: GROUP });
    expect(cache.read("miss")).toEqual({ kind: "miss" });
    expect(cache.read("unknown")).toBeNull();
    now += 8 * DAY;
    expect(cache.read("hit")?.kind).toBe("hit");
    expect(cache.read("miss")).toBeNull();
    now += 23 * DAY;
    expect(cache.read("hit")).toBeNull();
  });
});

function coverArt(existing: readonly string[]) {
  return vi.fn<typeof fetch>().mockImplementation((input) => {
    const url = input instanceof Request ? input.url : input.toString();
    return Promise.resolve(
      new Response(null, {
        status: existing.some((group) => url.includes(group)) ? 307 : 404,
      }),
    );
  });
}

describe("SongArtwork", () => {
  const song = { artist: "Mariah Carey", title: "All I Want for Christmas" };

  test("stores the first release group that has front art, then answers from the cache", async () => {
    const releaseGroups = vi.fn(() => Promise.resolve([OTHER_GROUP, GROUP]));
    const fetcher = coverArt([GROUP]);
    const art = new SongArtwork(
      new SongArtworkCache(new Database(":memory:")),
      { releaseGroups, fetch: fetcher },
    );
    expect(art.cached(song)).toBeNull();
    const [first, second] = await Promise.all([
      art.lookup(song),
      art.lookup(song),
    ]);
    expect(first).toEqual({ kind: "hit", releaseGroup: GROUP });
    expect(second).toEqual(first);
    expect(releaseGroups).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(art.cached({ ...song, artist: "MARIAH CAREY" })).toEqual(first);
    await art.lookup(song);
    expect(releaseGroups).toHaveBeenCalledTimes(1);
  });

  test("a song without any front art is cached as a miss", async () => {
    const releaseGroups = vi.fn(() => Promise.resolve([GROUP]));
    const art = new SongArtwork(
      new SongArtworkCache(new Database(":memory:")),
      {
        releaseGroups,
        fetch: coverArt([]),
      },
    );
    expect(await art.lookup(song)).toEqual({ kind: "miss" });
    expect(art.cached(song)).toEqual({ kind: "miss" });
  });

  test("a busy catalog or failed request is not cached", async () => {
    const releaseGroups = vi
      .fn<() => Promise<string[]>>()
      .mockRejectedValueOnce(
        new MusicError(429, "catalog_busy", "Music search is busy."),
      )
      .mockResolvedValueOnce([GROUP]);
    const art = new SongArtwork(
      new SongArtworkCache(new Database(":memory:")),
      {
        releaseGroups,
        fetch: coverArt([GROUP]),
      },
    );
    expect(await art.lookup(song)).toEqual({ kind: "unavailable" });
    expect(art.cached(song)).toBeNull();
    expect(await art.lookup(song)).toEqual({
      kind: "hit",
      releaseGroup: GROUP,
    });
  });

  test("at most three lookups wait on MusicBrainz at once", async () => {
    const gate = Promise.withResolvers<string[]>();
    const art = new SongArtwork(
      new SongArtworkCache(new Database(":memory:")),
      {
        releaseGroups: () => gate.promise,
        fetch: coverArt([]),
      },
    );
    const waiting = ["a", "b", "c"].map((title) =>
      art.lookup({ artist: "x", title }),
    );
    expect(await art.lookup({ artist: "x", title: "d" })).toEqual({
      kind: "unavailable",
    });
    gate.resolve([]);
    expect(await Promise.all(waiting)).toEqual([
      { kind: "miss" },
      { kind: "miss" },
      { kind: "miss" },
    ]);
  });
});

describe("MusicCatalog.songReleaseGroups", () => {
  test("asks for the recording by artist and ranks official albums and singles first", async () => {
    const urls: string[] = [];
    const fetcher = vi.fn<typeof fetch>().mockImplementation((input) => {
      urls.push(input instanceof Request ? input.url : input.toString());
      return Promise.resolve(
        Response.json({
          recordings: [
            {
              releases: [
                {
                  status: "Official",
                  "release-group": {
                    id: OTHER_GROUP,
                    "primary-type": "Album",
                    "secondary-types": ["Compilation"],
                  },
                },
                {
                  status: "Official",
                  "release-group": { id: GROUP, "primary-type": "Album" },
                },
              ],
            },
            { releases: null },
          ],
        }),
      );
    });
    const catalog = new MusicCatalog(fetcher);
    expect(
      await catalog.songReleaseGroups(
        'Mariah "Carey"',
        "All I Want",
        new AbortController().signal,
      ),
    ).toEqual([GROUP, OTHER_GROUP]);
    const query = new URL(urls[0] ?? "").searchParams.get("query");
    expect(query).toBe(
      String.raw`recording:"All I Want" AND artist:"Mariah \"Carey\""`,
    );
  });
});
