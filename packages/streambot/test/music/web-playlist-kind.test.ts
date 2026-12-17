import { Database } from "bun:sqlite";
import { z } from "zod";
import { afterEach, describe, expect, test } from "vitest";
import { MediaHistoryStore } from "@shepherdjerred/streambot/history/media-history.ts";
import {
  PlaylistListSchema,
  PlaylistPageSchema,
} from "@shepherdjerred/streambot/music/playlist-contracts.ts";
import {
  inferPlaylistKind,
  playlistItemKind,
  PlaylistStore,
} from "@shepherdjerred/streambot/music/playlists.ts";
import { musicSource } from "@shepherdjerred/streambot/music/service.ts";
import { librarySource } from "@shepherdjerred/streambot/music/playlist-files.ts";
import { musicArtworkUrl } from "@shepherdjerred/streambot/music/artwork.ts";
import type { Source } from "@shepherdjerred/streambot/sources/source.ts";
import { shuffled } from "@shepherdjerred/streambot/web/server/music.ts";
import { fixtureMusic, ALBUM, SONG } from "#music-fixture";
import { albumSelection } from "#web-fixture-music";
import { GUILD, USER, webFixture } from "#web-fixture";

const ORIGIN = "http://127.0.0.1:8080";
const VIEWER = { userId: USER, guildId: GUILD };
const SONG_SOURCE = musicSource(SONG);
const AUDIO = librarySource({
  path: "/data/music/Daft Punk/Get Lucky.flac",
  title: "Get Lucky",
});
const FILM: Source = {
  kind: "file",
  path: "/media/movies/arrival.mkv",
  title: "Arrival",
};
const LINK: Source = {
  kind: "url",
  url: "https://www.youtube.com/watch?v=h5EofwRzit0",
};

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

describe("item kinds", () => {
  test("songs and audio are music, films are video, a plain link is either", () => {
    expect(playlistItemKind(SONG_SOURCE)).toBe("music");
    expect(playlistItemKind(AUDIO)).toBe("music");
    expect(playlistItemKind({ ...AUDIO, mode: undefined })).toBe("music");
    expect(playlistItemKind(FILM)).toBe("video");
    expect(playlistItemKind(LINK)).toBe("either");
    expect(playlistItemKind({ ...LINK, mode: "music" })).toBe("music");
    expect(playlistItemKind({ ...LINK, mode: "video" })).toBe("video");
  });

  test("all music implies Music; anything else implies Video", () => {
    expect(inferPlaylistKind([SONG_SOURCE, AUDIO])).toBe("music");
    expect(inferPlaylistKind([])).toBe("music");
    expect(inferPlaylistKind([SONG_SOURCE, FILM])).toBe("video");
    expect(inferPlaylistKind([LINK])).toBe("video");
  });
});

/** The production schema before kinds: the tables exactly as the previous release created them. */
function legacyDatabase(): Database {
  const db = new Database(":memory:");
  db.run(`CREATE TABLE music_playlists (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL, guild_id TEXT,
      revision INTEGER NOT NULL DEFAULT 0, UNIQUE(user_id, name));
    CREATE TABLE music_playlist_items (
      id TEXT PRIMARY KEY, playlist_id TEXT NOT NULL REFERENCES music_playlists(id) ON DELETE CASCADE,
      position INTEGER NOT NULL, title TEXT NOT NULL, source_json TEXT NOT NULL);
    CREATE INDEX music_playlist_order ON music_playlist_items(playlist_id, position);
    CREATE TABLE music_playlist_migrations (id TEXT PRIMARY KEY);
    INSERT INTO music_playlist_migrations VALUES ('saved-queues-v1');`);
  const playlists: Record<string, readonly Source[]> = {
    songs: [SONG_SOURCE, AUDIO],
    mixed: [SONG_SOURCE, FILM],
    links: [LINK],
    empty: [],
  };
  for (const [name, sources] of Object.entries(playlists)) {
    db.query(
      "INSERT INTO music_playlists(id,user_id,name,guild_id,revision) VALUES (?1,?2,?3,NULL,3)",
    ).run(name, USER, name);
    sources.forEach((source, position) => {
      db.query("INSERT INTO music_playlist_items VALUES (?1,?2,?3,?4,?5)").run(
        crypto.randomUUID(),
        name,
        position,
        name + String(position),
        JSON.stringify(source),
      );
    });
  }
  return db;
}

describe("kind migration", () => {
  test("backfills each existing playlist from its items, once", () => {
    const db = legacyDatabase();
    cleanups.push(() => {
      db.close();
    });
    const store = new PlaylistStore(db);
    const kinds = Object.fromEntries(
      store.list(VIEWER, "mine").map((item) => [item.id, item.kind]),
    );
    expect(kinds).toEqual({
      songs: "music",
      mixed: "video",
      links: "video",
      empty: "music",
    });
    // Revisions are untouched, so pages open before the deploy keep editing.
    expect(store.read("songs", VIEWER).revision).toBe(3);
    expect(store.read("songs", VIEWER).cover_item_id).toBeNull();
    // A second open neither re-adds the columns nor re-runs the backfill.
    db.query("UPDATE music_playlists SET kind='video' WHERE id='songs'").run();
    const reopened = new PlaylistStore(db);
    expect(reopened.read("songs", VIEWER).kind).toBe("video");
  });

  test("the column refuses an unknown kind", () => {
    const db = legacyDatabase();
    cleanups.push(() => {
      db.close();
    });
    new PlaylistStore(db);
    expect(() =>
      db
        .query("UPDATE music_playlists SET kind='podcast' WHERE id='songs'")
        .run(),
    ).toThrow(/CHECK constraint/u);
  });
});

describe("store", () => {
  test("refuses an item of the other kind and keeps either-kind links", () => {
    const history = new MediaHistoryStore(":memory:");
    cleanups.push(() => {
      history.close();
    });
    const films = history.playlists.create(VIEWER, "Films", [], "video");
    expect(() =>
      history.playlists.edit(films.id, VIEWER, films.revision, (value) => {
        value.items.push({
          id: crypto.randomUUID(),
          title: "Get Lucky",
          source: SONG_SOURCE,
        });
      }),
    ).toThrow(/is music, and this is a Video playlist/u);
    const withLink = history.playlists.edit(
      films.id,
      VIEWER,
      films.revision,
      (value) => {
        value.items.push({
          id: crypto.randomUUID(),
          title: "A talk",
          source: LINK,
        });
      },
    );
    expect(withLink.items).toHaveLength(1);
    expect(() =>
      history.playlists.create(
        VIEWER,
        "Songs",
        [{ title: "Arrival", source: FILM }],
        "music",
      ),
    ).toThrow(/is a video, and this is a Music playlist/u);
    // Legacy and Discord saves take the kind their items imply.
    history.saveQueue(USER, "Saved", [
      { title: "Get Lucky", provider: "local", source: SONG_SOURCE },
    ]);
    expect(
      history.playlists
        .list({ userId: USER, guildId: "" }, "mine")
        .find((item) => item.name === "Saved")?.kind,
    ).toBe("music");
    // Saving over it with videos replaces the items and the kind together.
    history.saveQueue(USER, "Saved", [
      { title: "Arrival", provider: "local", source: FILM },
    ]);
    const resaved = history.playlists
      .list({ userId: USER, guildId: "" }, "mine")
      .find((item) => item.name === "Saved");
    expect(resaved?.kind).toBe("video");
    expect(resaved?.count).toBe(1);
  });

  test("a picked cover that is removed falls back to automatic", () => {
    const history = new MediaHistoryStore(":memory:");
    cleanups.push(() => {
      history.close();
    });
    const playlist = history.playlists.create(VIEWER, "Mix", [
      { title: "One", source: SONG_SOURCE },
      { title: "Two", source: AUDIO },
    ]);
    const second = playlist.items[1]?.id ?? "";
    const covered = history.playlists.edit(
      playlist.id,
      VIEWER,
      playlist.revision,
      (value) => {
        value.cover_item_id = second;
      },
    );
    expect(covered.cover_item_id).toBe(second);
    const removed = history.playlists.edit(
      playlist.id,
      VIEWER,
      covered.revision,
      (value) => {
        value.items = value.items.filter((item) => item.id !== second);
      },
    );
    expect(removed.cover_item_id).toBeNull();
  });
});

function start() {
  const history = new MediaHistoryStore(":memory:");
  const music = fixtureMusic();
  const fixture = webFixture(ORIGIN, "/nonexistent", false, {
    history,
    music,
    musicEnabled: true,
  });
  cleanups.push(() => {
    music.loads.close();
    fixture.close();
    history.close();
  });
  return { fixture, history };
}

function mutate(f: ReturnType<typeof webFixture>, payload: object) {
  return f.playlist(payload);
}

const ErrorBody = z.object({ code: z.string(), message: z.string() });

async function body(response: Promise<Response>): Promise<unknown> {
  const result = await response;
  return await result.json();
}

describe("web playlists", () => {
  test("create needs a kind, and a wrong-kind add is refused with playlist_kind", async () => {
    const { fixture } = start();
    const missing = await mutate(fixture, { action: "create", name: "Nope" });
    expect(missing.status).toBe(400);
    expect(ErrorBody.parse(await missing.json()).code).toBe(
      "playlist_kind_required",
    );
    const films = PlaylistPageSchema.parse(
      await body(
        mutate(fixture, { action: "create", name: "Films", kind: "video" }),
      ),
    );
    expect(films.kind).toBe("video");
    const refused = await mutate(fixture, {
      action: "add",
      id: films.id,
      revision: films.revision,
      selectionId: await albumSelection(fixture, {
        album: ALBUM,
        guildId: GUILD,
      }),
    });
    expect(refused.status).toBe(400);
    expect(ErrorBody.parse(await refused.json()).code).toBe("playlist_kind");
  });

  test("the owner picks a cover; the list and page show it", async () => {
    const { fixture, history } = start();
    const playlist = history.playlists.create(VIEWER, "Covers", [
      { title: "Get Lucky", source: SONG_SOURCE },
      {
        title: "Spotify",
        source: musicSource({
          ...SONG,
          provider: "spotify",
          id: "5nTtCOCds6I0PHMNtqelas",
          artworkId: undefined,
          artworkUrl: "https://i.scdn.co/image/ab67616d0000b273abc",
          canonicalUrl: "https://open.spotify.com/track/5nTtCOCds6I0PHMNtqelas",
        }),
      },
    ]);
    const picked = playlist.items[1]?.id;
    const page = PlaylistPageSchema.parse(
      await body(
        mutate(fixture, {
          action: "cover",
          id: playlist.id,
          revision: playlist.revision,
          itemId: picked,
        }),
      ),
    );
    expect(page.coverItemId).toBe(picked);
    expect(page.artworkUrl).toBe("https://i.scdn.co/image/ab67616d0000b273abc");
    const list = PlaylistListSchema.parse(
      await body(
        fixture.handler(
          new Request(ORIGIN + "/api/playlists?scope=mine&guildId=" + GUILD, {
            headers: { cookie: fixture.cookie },
          }),
        ),
      ),
    );
    expect(list[0]?.artworkUrl).toBe(
      "https://i.scdn.co/image/ab67616d0000b273abc",
    );
    const automatic = PlaylistPageSchema.parse(
      await body(
        mutate(fixture, {
          action: "cover",
          id: page.id,
          revision: page.revision,
        }),
      ),
    );
    expect(automatic.coverItemId).toBeNull();
    expect(automatic.artworkUrl).toBe(musicArtworkUrl(SONG, GUILD));
  });

  test("play accepts a shuffle order for a whole playlist", async () => {
    const { fixture, history } = start();
    const playlist = history.playlists.create(VIEWER, "Shuffle", [
      { title: "Get Lucky", source: SONG_SOURCE },
    ]);
    await fixture.seed();
    const response = await fixture.handler(
      fixture.command({
        action: "play",
        selection: {
          kind: "playlist",
          id: playlist.id,
          revision: playlist.revision,
        },
        placement: "queue",
        transport: "listen",
        order: "shuffle",
      }),
    );
    expect(response.status).toBe(200);
  });
});

describe("shuffled", () => {
  test("permutes a copy and leaves the saved order alone", () => {
    const saved = [1, 2, 3, 4, 5];
    let calls = 0;
    // Always pick index 0: a fixed, non-identity permutation.
    const result = shuffled(saved, () => {
      calls += 1;
      return 0;
    });
    expect(saved).toEqual([1, 2, 3, 4, 5]);
    expect(result).toEqual([2, 3, 4, 5, 1]);
    expect(calls).toBe(4);
    expect(result.toSorted((a, b) => a - b)).toEqual(saved);
  });
});
