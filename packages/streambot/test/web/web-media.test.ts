import { afterEach, describe, expect, test, vi } from "vitest";
import { Database } from "bun:sqlite";
import { createHmac } from "node:crypto";
import { WebArtwork } from "@shepherdjerred/streambot/web/server/artwork.ts";
import {
  SongArtwork,
  SongArtworkCache,
  songKey,
} from "@shepherdjerred/streambot/music/song-artwork.ts";
import type { LibraryEntry } from "@shepherdjerred/streambot/sources/library.ts";
import { ALBUM } from "#music-fixture";
import {
  LibraryPageSchema,
  SportsResultsSchema,
  CommandResultSchema,
} from "@shepherdjerred/streambot/web/shared/contracts.ts";
import { CHANNEL, GUILD, LIBRARY, USER, webFixture } from "./web-fixture.ts";
import { roomPlayer } from "./web-fixture-login.ts";
import { fixtureSports } from "./web-fixture-media.ts";
import { logger } from "@shepherdjerred/streambot/util/logger.ts";

let fixture: ReturnType<typeof webFixture>;
const SONG_FILE: LibraryEntry = {
  path: "/media/music/Daft Punk/Random Access Memories/08 Get Lucky.flac",
  relativePath: "Daft Punk/Random Access Memories/08 Get Lucky.flac",
  library: "music",
  title: "08 Get Lucky",
};
afterEach(() => {
  fixture.close();
  vi.restoreAllMocks();
});

function get(path: string) {
  return new Request("http://127.0.0.1:8080" + path, {
    headers: { cookie: fixture.cookie },
  });
}

async function sports(query = "") {
  const response = await fixture.handler(
    get(
      "/api/sports?" +
        new URLSearchParams({ guildId: GUILD, query }).toString(),
    ),
  );
  expect(response.status).toBe(200);
  return SportsResultsSchema.parse(await response.json());
}

describe("web media artwork", () => {
  test("library and playback carry private lazy poster references; authorized images redirect to the real CDN", async () => {
    fixture = webFixture();
    const response = await fixture.handler(
      get("/api/library?guildId=" + GUILD),
    );
    const page = LibraryPageSchema.parse(await response.json());
    const arrival = page.items.find((item) => item.title === "Arrival");
    if (arrival?.artworkUrl === undefined)
      throw new Error("Expected Arrival artwork");
    expect(arrival.artworkUrl).toMatch(/^\/api\/artwork\?/u);
    expect(JSON.stringify(page)).not.toContain("/media/");
    expect(fixture.allocations()).toBe(0);
    const image = await fixture.handler(get(arrival.artworkUrl));
    expect(image.status).toBe(302);
    expect(image.headers.get("location")).toBe(
      "https://image.tmdb.org/t/p/w500/pEzNVQfdzYDzVK0XqxERIw2x2se.jpg",
    );
    expect(image.headers.get("content-security-policy")).toContain(
      "https://image.tmdb.org",
    );
    fixture.setMember(false);
    const deniedImage = await fixture.handler(get(arrival.artworkUrl));
    expect(deniedImage.status).toBe(403);
    fixture.setMember(true);
    await fixture.seed();
    const room = await fixture.room();
    expect(room.players[0]?.current?.artworkUrl).toBe(arrival.artworkUrl);
  });

  test("episodes share one poster lookup and external metadata cannot introduce arbitrary image hosts", async () => {
    fixture = webFixture();
    const lookup = vi.fn(() =>
      Promise.resolve({
        tmdbTitle: "Severance",
        posterUrl: "https://image.tmdb.org/t/p/w500/series.jpg",
      }),
    );
    const artwork = new WebArtwork(() => LIBRARY, lookup);
    const urls = LIBRARY.filter((entry) => entry.series === "Severance").map(
      (entry) => artwork.forEntry(entry, GUILD),
    );
    const ids = urls.map(
      (url = "") =>
        new URL(url, "http://127.0.0.1:8080").searchParams.get("id") ?? "",
    );
    await Promise.all(ids.map((id) => artwork.resolve(id)));
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledWith("Severance", null);
    const source = {
      kind: "url" as const,
      url: "https://www.youtube.com/watch?v=QrR_gm6RqCo",
    };
    expect(
      artwork.forSource(source, GUILD, "http://127.0.0.1/private"),
    ).toBeUndefined();
    expect(
      artwork.forSource(
        source,
        GUILD,
        "https://user:secret@i.ytimg.com/image.jpg",
      ),
    ).toBeUndefined();
    const search = await fixture.catalog.search(
      new URLSearchParams({ query: "Tiny Desk", source: "youtube" }),
      { guildId: GUILD, channelId: CHANNEL, userId: USER },
      "owner",
      new AbortController().signal,
    );
    expect(search[0]?.artworkUrl).toBe(
      "https://i.ytimg.com/vi/QrR_gm6RqCo/hqdefault.jpg",
    );
  });

  test("absent poster metadata leaves media usable and rejects unknown artwork references", async () => {
    fixture = webFixture();
    const missing = new WebArtwork(
      () => LIBRARY,
      () => Promise.resolve(null),
    );
    const entry = LIBRARY[0];
    if (entry === undefined) throw new Error("Expected a library entry");
    const url = new URL(
      missing.forEntry(entry, GUILD) ?? "",
      "http://127.0.0.1:8080",
    );
    for (const id of [url.searchParams.get("id") ?? "", "unknown"]) {
      const response = await missing.resolve(id);
      expect(response.status).toBe(404);
      expect(response.headers.get("cache-control")).toBe(
        "private, max-age=86400",
      );
      expect(await response.json()).toEqual({
        code: "artwork_unavailable",
        message: "Artwork is unavailable for this title.",
      });
    }
    const disabled = new WebArtwork(() => LIBRARY, undefined);
    expect(disabled.forEntry(entry, GUILD)).toBeUndefined();
  });
});

describe("cacheable artwork and song art", () => {
  test("a missing poster stays a cacheable 404 through the API instead of no-store", async () => {
    fixture = webFixture();
    const response = await fixture.handler(
      get(
        "/api/artwork?" +
          new URLSearchParams({ guildId: GUILD, id: "x" }).toString(),
      ),
    );
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe(
      "private, max-age=86400",
    );
  });

  test("music files never ask TMDB; they use song art from MusicBrainz", async () => {
    fixture = webFixture();
    const lookup = vi.fn(() => Promise.resolve(null));
    const songs = new SongArtwork(
      new SongArtworkCache(new Database(":memory:")),
      { releaseGroups: () => Promise.resolve([]) },
    );
    songs.cache.write(
      songKey({ artist: "Daft Punk", title: "Get Lucky" }),
      ALBUM,
    );
    const artwork = new WebArtwork(() => [SONG_FILE], lookup);
    expect(artwork.forEntry(SONG_FILE, GUILD)).toBeUndefined();
    artwork.connect({ secret: "fixture-secret", songs });
    expect(artwork.forEntry(SONG_FILE, GUILD)).toBe(
      "/api/music/artwork?" +
        new URLSearchParams({ guildId: GUILD, id: ALBUM }).toString(),
    );
    expect(
      artwork.forSource(
        { kind: "file", path: SONG_FILE.path, title: SONG_FILE.title },
        GUILD,
      ),
    ).toContain(ALBUM);
    const id = createHmac(
      "sha256",
      createHmac("sha256", "fixture-secret")
        .update("streambot-artwork-v1")
        .digest(),
    )
      .update(SONG_FILE.path)
      .digest("hex");
    const response = await artwork.resolve(id);
    expect(response.status).toBe(404);
    expect(lookup).not.toHaveBeenCalled();
  });

  test("artwork URLs are signed with the deployment secret, so they survive a restart", () => {
    fixture = webFixture();
    const urls = ["fixture-secret", "fixture-secret", "other-secret"].map(
      (secret) => {
        const artwork = new WebArtwork(
          () => LIBRARY,
          () => Promise.resolve(null),
        );
        artwork.connect({
          secret,
          songs: new SongArtwork(
            new SongArtworkCache(new Database(":memory:")),
            { releaseGroups: () => Promise.resolve([]) },
          ),
        });
        const entry = LIBRARY[0];
        if (entry === undefined) throw new Error("Expected a library entry");
        return artwork.forEntry(entry, GUILD);
      },
    );
    expect(urls[0]).toBe(urls[1]);
    expect(urls[0]).not.toBe(urls[2]);
  });

  test("a YouTube song looks up its album art lazily and falls back to the thumbnail", async () => {
    fixture = webFixture();
    const releaseGroups = vi.fn(() => Promise.resolve([ALBUM]));
    const songs = new SongArtwork(
      new SongArtworkCache(new Database(":memory:")),
      {
        releaseGroups,
        fetch: vi
          .fn<typeof fetch>()
          .mockImplementation(() =>
            Promise.resolve(new Response(null, { status: 307 })),
          ),
      },
    );
    const artwork = new WebArtwork(() => [], undefined);
    artwork.connect({ secret: "fixture-secret", songs });
    const source = {
      kind: "url" as const,
      url: "https://www.youtube.com/watch?v=yXQViqx6GMY",
    };
    const thumbnail = "https://i.ytimg.com/vi/yXQViqx6GMY/hqdefault.jpg";
    const title =
      "Mariah Carey - All I Want for Christmas Is You (Plankton Cover";
    // Search results never pay for a lookup.
    expect(artwork.forSource(source, GUILD, thumbnail)).toBe(thumbnail);
    const lazy = artwork.forSource(source, GUILD, thumbnail, title) ?? "";
    expect(lazy).toMatch(/^\/api\/artwork\/song\?/u);
    const params = new URL(lazy, "http://127.0.0.1").searchParams;
    expect(params.get("artist")).toBe("Mariah Carey");
    expect(params.get("title")).toBe("All I Want for Christmas Is You");
    const tampered = new URLSearchParams(params);
    tampered.set("title", "Something else");
    const refused = await artwork.resolveSong(tampered);
    expect(refused.status).toBe(404);
    expect(releaseGroups).not.toHaveBeenCalled();
    const found = await artwork.resolveSong(params);
    expect(found.status).toBe(302);
    expect(found.headers.get("location")).toBe(
      "/api/music/artwork?" +
        new URLSearchParams({ guildId: GUILD, id: ALBUM }).toString(),
    );
    expect(found.headers.get("cache-control")).toBe("private, max-age=86400");
    // Now cached: the page links the album art directly.
    expect(artwork.forSource(source, GUILD, thumbnail, title)).toBe(
      found.headers.get("location"),
    );
    const unknown = artwork.forSource(
      source,
      GUILD,
      thumbnail,
      "Nobody - Nothing",
    );
    releaseGroups.mockResolvedValueOnce([]);
    const fallback = await artwork.resolveSong(
      new URL(unknown ?? "", "http://127.0.0.1").searchParams,
    );
    expect(fallback.headers.get("location")).toBe(thumbnail);
    expect(
      artwork.forSource(source, GUILD, thumbnail, "Nobody - Nothing"),
    ).toBe(thumbnail);
  });
});

describe("web live sports", () => {
  test("provider failures retain safe diagnostics without private data in logs or responses", async () => {
    fixture = webFixture();
    const timeout = new DOMException(
      "private stream URL and credential",
      "TimeoutError",
    );
    const network = Object.assign(new Error("private provider URL"), {
      code: "ECONNRESET",
    });
    vi.spyOn(fixtureSports, "listToday").mockRejectedValueOnce(
      new AggregateError([timeout, network], "private provider details"),
    );
    const logged = vi.spyOn(logger, "error").mockImplementation(vi.fn());
    const response = await fixture.handler(get("/api/sports?guildId=" + GUILD));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      code: "unavailable",
      message: "Streambot could not complete this request. Try again shortly.",
    });
    expect(logged).toHaveBeenCalledExactlyOnceWith("web request failed", {
      layer: "web",
      endpoint: "/api/sports",
      failure: {
        kind: "aggregate",
        causes: [{ kind: "timeout" }, { kind: "network" }],
      },
    });
    expect(JSON.stringify(logged.mock.calls)).not.toContain("private");
    expect(JSON.stringify(logged.mock.calls)).not.toContain(GUILD);
    expect(fixture.allocations()).toBe(0);
  });

  test("the web provider choice reaches the catalog before fetching listings", async () => {
    fixture = webFixture();
    const listing = vi.spyOn(fixtureSports, "listToday");
    await sports();
    expect(listing).toHaveBeenLastCalledWith(
      expect.any(AbortSignal),
      "streameast",
    );
    const response = await fixture.handler(
      get("/api/sports?guildId=" + GUILD + "&provider=tvsportslive"),
    );
    expect(response.status).toBe(200);
    expect(listing).toHaveBeenLastCalledWith(
      expect.any(AbortSignal),
      "tvsportslive",
    );
  });
  test("sports listings require the gate and current membership before provider access", async () => {
    fixture = webFixture();
    const browse = vi.spyOn(fixture.catalog.sports, "browse");
    fixture.setSportsEnabled(false);
    const disabled = await fixture.handler(get("/api/sports?guildId=" + GUILD));
    expect(disabled.status).toBe(403);
    expect(browse).not.toHaveBeenCalled();
    fixture.setSportsEnabled(true);
    fixture.setMember(false);
    const nonmember = await fixture.handler(
      get("/api/sports?guildId=" + GUILD),
    );
    expect(nonmember.status).toBe(403);
    expect(browse).not.toHaveBeenCalled();
    expect(fixture.allocations()).toBe(0);
  });

  test("StreamEast search returns opaque events; queue, next and now use the shared sports resolver", async () => {
    fixture = webFixture();
    const today = await sports();
    expect(today).toHaveLength(3);
    expect(today.every((event) => event.provider === "streameast")).toBe(true);
    expect(today.filter((event) => event.proOnly === true)).toHaveLength(1);
    expect(JSON.stringify(today)).not.toContain("pageUrl");
    expect(fixture.allocations()).toBe(0);
    const matches = await sports("Seattle Seahawks");
    expect(matches).toHaveLength(1);
    const live = matches[0];
    if (live === undefined) throw new Error("Expected the live Seahawks event");
    await fixture.seed();
    for (const [placement, type] of [
      ["queue", "ADD"],
      ["next", "ADD_NEXT"],
      ["now", "PLAY_NOW"],
    ]) {
      const response = await fixture.handler(
        fixture.command({
          action: "play",
          placement,
          selection: { kind: "sports", id: live.id },
        }),
      );
      expect(response.status).toBe(200);
      const result = CommandResultSchema.parse(await response.json());
      expect(result.message).toContain(live.title);
      expect(fixture.events.at(-1)).toMatchObject({
        type,
        requesterId: USER,
        source: {
          kind: "url",
          mode: "video",
          url: "https://v2.streameast.ga/seattle-seahawks-san-francisco-49ers-1/",
        },
      });
      if (placement !== "now")
        expect(fixture.events.at(-1)).not.toHaveProperty("preResolved");
    }
    const player = await roomPlayer(fixture);
    const queue = player?.queue ?? [];
    expect(queue.length).toBeGreaterThan(0);
    expect(queue.every((item) => item.title === live.title)).toBe(true);
  });

  test("upcoming games cannot allocate a userbot and selected live games still obey the sports gate", async () => {
    fixture = webFixture();
    const today = await sports();
    const upcoming = today.find((event) => event.status === "scheduled");
    const live = today.find((event) => event.status === "live");
    if (upcoming === undefined || live === undefined)
      throw new Error("Expected live and upcoming events");
    const response = await fixture.handler(
      fixture.command({
        action: "play",
        placement: "queue",
        selection: { kind: "sports", id: upcoming.id },
      }),
    );
    expect(response.status).toBe(409);
    expect(fixture.allocations()).toBe(0);
    expect(() =>
      fixture.catalog.select({ kind: "sports", id: live.id }, "another-viewer"),
    ).toThrow("expired");
    fixture.setSportsEnabled(false);
    const denied = await fixture.handler(
      fixture.command({
        action: "play",
        placement: "queue",
        selection: { kind: "sports", id: live.id },
      }),
    );
    expect(denied.status).toBe(409);
    expect(fixture.events).toHaveLength(0);
  });

  test("Pro-only games are listed as such and cannot allocate a userbot", async () => {
    fixture = webFixture();
    const listing = await sports();
    const pro = listing.find((event) => event.proOnly === true);
    expect(pro).toMatchObject({
      title: "Fiji Women vs Australia Women",
      status: "live",
    });
    const response = await fixture.handler(
      fixture.command({
        action: "play",
        placement: "queue",
        selection: { kind: "sports", id: pro!.id },
      }),
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "sports_pro_only" });
    expect(fixture.allocations()).toBe(0);
    expect(fixture.events).toHaveLength(0);
  });
});
