import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { afterEach, expect, test } from "vitest";
import { MediaHistoryStore } from "@shepherdjerred/streambot/history/media-history.ts";
import { PlaylistPageSchema } from "@shepherdjerred/streambot/music/playlist-contracts.ts";
import {
  assertPlaylistFilesExist,
  librarySource,
} from "@shepherdjerred/streambot/music/playlist-files.ts";
import { musicSource } from "@shepherdjerred/streambot/music/service.ts";
import type { LibraryEntry } from "@shepherdjerred/streambot/sources/library.ts";
import {
  SearchResponseSchema,
  type Row,
} from "@shepherdjerred/streambot/web/shared/search-contracts.ts";
import { fixtureMusic, SONG } from "#music-fixture";
import { GUILD, LIBRARY, USER, webFixture } from "#web-fixture";

const ORIGIN = "http://127.0.0.1:8080";
const MUSIC_ENTRY: LibraryEntry = {
  path: "/data/music/Cover - Local Anthem.flac",
  relativePath: "Cover - Local Anthem.flac",
  library: "music",
  title: "Cover - Local Anthem",
};
const GONE_ENTRY: LibraryEntry = {
  path: "/data/music/Cover - Vanished.mp3",
  relativePath: "Cover - Vanished.mp3",
  library: "music",
  title: "Cover - Vanished",
};

let history: MediaHistoryStore | undefined;
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function start() {
  const store = new MediaHistoryStore(":memory:");
  history = store;
  const music = fixtureMusic();
  const result = webFixture(ORIGIN, "/nonexistent", false, {
    history: store,
    music,
    musicEnabled: true,
    library: [...LIBRARY, MUSIC_ENTRY, GONE_ENTRY],
  });
  cleanups.push(() => {
    music.loads.close();
    result.close();
    store.close();
  });
  return result;
}

async function libraryRows(
  f: ReturnType<typeof webFixture>,
  q: string,
): Promise<Row[]> {
  const response = await f.handler(
    new Request(
      ORIGIN +
        "/api/search/v2?" +
        new URLSearchParams({ kind: "library", q, guildId: GUILD }).toString(),
      { headers: { cookie: f.cookie } },
    ),
  );
  return SearchResponseSchema.parse(await response.json()).items;
}

function mutate(f: ReturnType<typeof webFixture>, payload: object) {
  const request = f.command({ action: "volume", percent: 100 });
  return f.handler(
    new Request(ORIGIN + "/api/playlists", {
      method: "POST",
      headers: request.headers,
      body: JSON.stringify({ ...payload, guildId: GUILD }),
    }),
  );
}

async function page(response: Promise<Response>) {
  const result = await response;
  return PlaylistPageSchema.parse(await result.json());
}

function onlyRow(rows: readonly Row[], title: string): Row {
  const row = rows.find((item) => item.title === title);
  if (row === undefined) throw new Error("Missing row " + title);
  return row;
}

test("audio library rows offer Listen and a playlist selection; video rows stay Watch", async () => {
  const f = start();
  const audio = onlyRow(
    await libraryRows(f, "Local Anthem"),
    "Cover - Local Anthem",
  );
  expect(audio).toMatchObject({
    kind: "library",
    subtitle: "music",
    actions: ["listen"],
  });
  expect(audio.playlistSelectionId).toBeDefined();
  const video = onlyRow(await libraryRows(f, "arrival"), "Arrival");
  expect(video.actions).toEqual(["watch"]);
  expect(video.playlistSelectionId).toBeUndefined();
});

test("a local file is added to a playlist beside a streaming song and shown as local", async () => {
  const f = start();
  const audio = onlyRow(
    await libraryRows(f, "Local Anthem"),
    "Cover - Local Anthem",
  );
  const created = await page(mutate(f, { action: "create", name: "Mixed" }));
  const withLocal = await page(
    mutate(f, {
      action: "add",
      id: created.id,
      revision: created.revision,
      selectionId: audio.playlistSelectionId,
    }),
  );
  expect(withLocal.items).toHaveLength(1);
  expect(withLocal.items[0]).toMatchObject({
    title: "Cover - Local Anthem",
    local: "audio",
    matched: false,
  });
  expect(withLocal.items[0]?.music).toBeUndefined();
  expect(withLocal.items[0]?.selectionId).toBeDefined();
  const stored = history?.playlists.read(created.id, {
    userId: USER,
    guildId: GUILD,
  });
  expect(stored?.items[0]?.source).toEqual({
    kind: "file",
    path: MUSIC_ENTRY.path,
    title: "Cover - Local Anthem",
  });
});

test("playing a playlist with a removed local file fails with file_missing", async () => {
  const f = start();
  const gone = onlyRow(await libraryRows(f, "Vanished"), "Cover - Vanished");
  const created = await page(mutate(f, { action: "create", name: "Gone" }));
  const added = await page(
    mutate(f, {
      action: "add",
      id: created.id,
      revision: created.revision,
      selectionId: gone.playlistSelectionId,
    }),
  );
  const response = await f.handler(
    f.command({
      action: "play",
      selection: { kind: "playlist", id: added.id, revision: added.revision },
      placement: "queue",
      transport: "listen",
    }),
  );
  expect(response.status).toBe(409);
  const body = z.object({ code: z.string() }).parse(await response.json());
  expect(body.code).toBe("file_missing");
});

test("a mixed playlist of streaming and local items survives a reopen", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "streambot-mixed-playlist-"));
  const db = path.join(dir, "history.sqlite");
  const viewer = { userId: USER, guildId: GUILD };
  const track = SONG;
  const streaming = musicSource(track, "https://music.youtube.com/watch?v=abc");
  const local = librarySource(MUSIC_ENTRY);
  const first = new MediaHistoryStore(db);
  const created = first.playlists.create(viewer, "Mixed", [
    { title: "Streaming", source: streaming },
    { title: local.title, source: local },
  ]);
  first.close();
  const reopened = new MediaHistoryStore(db);
  try {
    const read = reopened.playlists.read(created.id, viewer);
    expect(read.items.map((item) => item.source)).toEqual([
      { ...streaming, mode: undefined },
      { kind: "file", path: MUSIC_ENTRY.path, title: MUSIC_ENTRY.title },
    ]);
    expect(read.items[1]?.source.kind).toBe("file");
  } finally {
    reopened.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("assertPlaylistFilesExist names a missing file and ignores streaming items", async () => {
  const local = librarySource(MUSIC_ENTRY);
  await expect(
    assertPlaylistFilesExist([local], () => Promise.resolve(false)),
  ).rejects.toMatchObject({ status: 409, code: "file_missing" });
  await expect(
    assertPlaylistFilesExist([local], () => Promise.resolve(true)),
  ).resolves.toBeUndefined();
  await expect(
    assertPlaylistFilesExist(
      [{ kind: "url", url: "https://example.com/a" }],
      () => Promise.resolve(false),
    ),
  ).resolves.toBeUndefined();
});
