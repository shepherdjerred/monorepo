import { Database } from "bun:sqlite";
import { describe, expect, test, vi } from "vitest";
import {
  aiCoverBadge,
  audioSong,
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

  test.each([
    // A spaced "_" stands for "/", which a filename cannot hold.
    [
      "Boney M. - Mary's Boy Child _ Oh My Lord (Plankton Cover)",
      "Boney M.",
      "Mary's Boy Child Oh My Lord",
    ],
    // A trailing "_" stands for "?".
    [
      "Band Aid - Do They Know It's Christmas_ (Plankton Cover)",
      "Band Aid",
      "Do They Know It's Christmas",
    ],
    // An inner "_" stands for "/" or ":".
    ["K_DA - POP_STARS (Plankton Cover)", "K DA", "POP STARS"],
    ["Ed Sheeran - Shape of You – Stripped", "Ed Sheeran", "Shape of You"],
    ["Queen - Don't Stop Me Now - Remastered", "Queen", "Don't Stop Me Now"],
    ["Queen - Don't Stop Me Now - 2011 Remaster", "Queen", "Don't Stop Me Now"],
    [
      "The Beatles - Here Comes the Sun (Remastered 2009)",
      "The Beatles",
      "Here Comes the Sun",
    ],
    // `normalizeTitle` lifts the year out, leaving the group unclosed.
    [
      "The Beatles - Here Comes the Sun (Remastered (2009)",
      "The Beatles",
      "Here Comes the Sun",
    ],
    ["Wham! - Last Christmas - Single Version", "Wham!", "Last Christmas"],
    ["Wham! - Last Christmas (Pudding Mix Version)", "Wham!", "Last Christmas"],
    [
      "Nirvana - Lake of Fire - Live at MTV Unplugged",
      "Nirvana",
      "Lake of Fire",
    ],
    ["Nirvana - Lake of Fire (Live)", "Nirvana", "Lake of Fire"],
    // Words that only start like an edition stay in the title.
    ["Oasis - Live Forever", "Oasis", "Live Forever"],
    [
      "Wham! - Club Tropicana - Liverpool",
      "Wham!",
      "Club Tropicana - Liverpool",
    ],
  ])("%s searches %s / %s", (raw, artist, title) => {
    expect(parseSongTitle(raw)).toMatchObject({ artist, title });
  });

  test("a bare track number is not an artist", () => {
    expect(parseSongTitle("01 - FIRESTARTER")).toBeNull();
    expect(parseSongTitle("112 - Peaches & Cream")).toBeNull();
    expect(
      audioSong({
        relativePath: "01 - FIRESTARTER.flac",
        title: "01 - FIRESTARTER",
      }),
    ).toBeNull();
  });

  test("audio files name their song by folder or by title", () => {
    expect(
      audioSong({
        relativePath: "The Prodigy/Fat of the Land/01 Firestarter.flac",
        title: "01 Firestarter",
      }),
    ).toEqual({ artist: "The Prodigy", title: "Firestarter" });
    expect(
      audioSong({
        relativePath: "Maroon 5 - Payphone (Plankton Cover).flac",
        title: "Maroon 5 - Payphone (Plankton Cover)",
      }),
    ).toEqual({
      artist: "Maroon 5",
      title: "Payphone",
      cover: { character: "Plankton" },
    });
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

  test("checks up to six release groups for a front cover", async () => {
    const groups = Array.from(
      { length: 7 },
      (_, index) => String(index) + GROUP.slice(1),
    );
    const fetcher = coverArt([groups[5] ?? ""]);
    const art = new SongArtwork(
      new SongArtworkCache(new Database(":memory:")),
      { releaseGroups: () => Promise.resolve(groups), fetch: fetcher },
    );
    expect(await art.lookup(song)).toEqual({
      kind: "hit",
      releaseGroup: groups[5],
    });
    expect(fetcher).toHaveBeenCalledTimes(6);

    const beyond = coverArt([groups[6] ?? ""]);
    const later = new SongArtwork(
      new SongArtworkCache(new Database(":memory:")),
      { releaseGroups: () => Promise.resolve(groups), fetch: beyond },
    );
    expect(await later.lookup(song)).toEqual({ kind: "miss" });
    expect(beyond).toHaveBeenCalledTimes(6);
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

/** A release group id that reads as its label in failures. */
function id(n: number): string {
  return String(n).padStart(8, "0") + GROUP.slice(8);
}

/** A recording credited to `name` (nobody when empty) whose only release is `group`. */
function credited(name: string, group: string) {
  return {
    "artist-credit": name === "" ? [] : [{ name }],
    releases: [
      {
        status: "Official",
        date: "2003",
        "release-group": { id: group, "primary-type": "Album" },
      },
    ],
  };
}

describe("MusicCatalog.songReleaseGroups", () => {
  const STUDIO = id(1);
  const SINGLE = id(2);
  const LIVE = id(3);
  const DJ_MIX = id(4);
  const VARIOUS = id(5);
  const REMIX = id(6);
  const BOOTLEG = id(7);
  const SOUNDTRACK = id(8);
  const OTHER_ARTIST = id(9);

  type Release = {
    status?: string;
    date?: string;
    "artist-credit"?: { name: string }[];
    "release-group": {
      id: string;
      "primary-type"?: string;
      "secondary-types"?: string[];
    };
  };

  async function rank(
    artist: string,
    recordings: {
      "artist-credit": { name: string }[];
      releases: Release[] | null;
    }[],
  ) {
    const urls: string[] = [];
    const fetcher = vi.fn<typeof fetch>().mockImplementation((input) => {
      urls.push(input instanceof Request ? input.url : input.toString());
      return Promise.resolve(Response.json({ recordings }));
    });
    const groups = await new MusicCatalog(fetcher).songReleaseGroups(
      artist,
      "Bring Me to Life",
      new AbortController().signal,
    );
    return { groups, url: new URL(urls[0] ?? "") };
  }

  const evanescence = [{ name: "Evanescence" }];

  test("asks for up to 100 recordings of the title by the artist", async () => {
    const { url } = await rank('Mariah "Carey"', []);
    expect(url.searchParams.get("query")).toBe(
      String.raw`recording:"Bring Me to Life" AND artist:"Mariah \"Carey\""`,
    );
    expect(url.searchParams.get("limit")).toBe("100");
  });

  test("live albums, DJ mixes, remixes and compilations lose to the studio album and single", async () => {
    const { groups } = await rank("Evanescence", [
      {
        "artist-credit": evanescence,
        releases: [
          {
            status: "Bootleg",
            date: "2004-06-05",
            "release-group": { id: BOOTLEG, "primary-type": "Album" },
          },
          {
            status: "Official",
            date: "2004-06-05",
            "release-group": {
              id: LIVE,
              "primary-type": "Album",
              "secondary-types": ["Live"],
            },
          },
          {
            status: "Official",
            date: "2003-01-01",
            "release-group": {
              id: DJ_MIX,
              "primary-type": "Album",
              "secondary-types": ["Compilation", "DJ-mix"],
            },
          },
          {
            status: "Official",
            date: "2003-11-24",
            "artist-credit": [{ name: "Various Artists" }],
            "release-group": { id: VARIOUS, "primary-type": "Album" },
          },
          {
            status: "Official",
            date: "2003-03-04",
            "release-group": { id: STUDIO, "primary-type": "Album" },
          },
          {
            status: "Official",
            date: "2003-04-07",
            "release-group": { id: SINGLE, "primary-type": "Single" },
          },
          {
            status: "Official",
            date: "2003-02-01",
            "release-group": { id: SOUNDTRACK, "primary-type": "Other" },
          },
        ],
      },
      {
        "artist-credit": [{ name: "Evanescence" }, { name: "Paul McCoy" }],
        releases: [
          {
            status: "Official",
            date: "2003-01-01",
            "release-group": {
              id: REMIX,
              "primary-type": "Single",
              "secondary-types": ["Remix"],
            },
          },
        ],
      },
    ]);
    expect(groups).toEqual([
      STUDIO,
      SINGLE,
      SOUNDTRACK,
      BOOTLEG,
      DJ_MIX,
      REMIX,
      VARIOUS,
      LIVE,
    ]);
  });

  test("the earliest release wins among equals; undated ones come last", async () => {
    const { groups } = await rank("Evanescence", [
      {
        "artist-credit": evanescence,
        releases: [
          {
            status: "Official",
            "release-group": { id: id(10), "primary-type": "Album" },
          },
          {
            status: "Official",
            date: "2006",
            "release-group": { id: id(11), "primary-type": "Album" },
          },
          {
            status: "Official",
            date: "2003-03-04",
            "release-group": { id: id(12), "primary-type": "Album" },
          },
        ],
      },
    ]);
    expect(groups).toEqual([id(12), id(11), id(10)]);
  });

  test("keeps only recordings credited to the artist, ignoring accents, case and punctuation", async () => {
    const { groups } = await rank("BEYONCE", [
      {
        "artist-credit": [{ name: "Some Tribute Band" }],
        releases: [
          {
            status: "Official",
            date: "1999",
            "release-group": { id: OTHER_ARTIST, "primary-type": "Single" },
          },
        ],
      },
      {
        "artist-credit": [{ name: "Beyoncé" }, { name: "JAY-Z" }],
        releases: [
          {
            status: "Official",
            date: "2003",
            "release-group": { id: STUDIO, "primary-type": "Album" },
          },
        ],
      },
      { "artist-credit": [{ name: "Beyoncé" }], releases: null },
    ]);
    expect(groups).toEqual([STUDIO]);
  });

  test("a recording with no credit never matches, and a punctuation-only artist still matches itself", async () => {
    const none = await rank("Evanescence", [credited("", OTHER_ARTIST)]);
    expect(none.groups).toEqual([]);
    const bang = await rank("!!!", [
      credited("", OTHER_ARTIST),
      credited("!!!", STUDIO),
    ]);
    expect(bang.groups).toEqual([STUDIO]);
  });
});
