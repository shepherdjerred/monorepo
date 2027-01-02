import { Database } from "bun:sqlite";
import { inflateSync } from "node:zlib";
import { describe, expect, test } from "vitest";
import {
  PlayerGameplaySnapshotSchema,
  type IngestBatch,
  type PlayerGameplaySnapshot,
} from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import { z } from "zod";
import {
  INGEST_CONTRACT,
  PlayersDirectoryResponseSchema,
  ServerOverviewResponseSchema,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import { PvpOverviewResponseSchema } from "@shepherdjerred/storm-stats/shared/gameplay-contract.ts";
import { PlayerProfileResponseSchema } from "@shepherdjerred/storm-stats/shared/player-contract.ts";
import { seedDemoData } from "@shepherdjerred/storm-stats/seed-demo.ts";
import { createPublicApp, createStaffApp } from "./app.ts";
import {
  DEMO_NO_SKIN_PLAYER_INDEXES,
  createDemoSkinTexturePort,
  demoSkinHashFor,
  renderDemoSkinPng,
} from "./demo/skins.ts";
import { decodeRgbaPng, encodeRgbaPng } from "./skins/png.ts";
import { drawnSkin } from "./skins/hat.ts";
import { DEMO_PLAYERS, playerUuidFor } from "./demo/profiles.ts";
import { classifyMetricRoute } from "./metrics.ts";
import { initializeSchema } from "./schema.ts";
import {
  MAX_SKIN_PNG_BYTES,
  SkinTextureService,
  createMojangSkinTexturePort,
  validateSkinPng,
  type SkinTexturePort,
  type TextureFetch,
  type SkinTexturePortResult,
} from "./skin-textures.ts";
import { StormStatsStore } from "./store.ts";
import {
  basePlayerSnapshot,
  createTestSkinTextures,
  requestJson,
} from "./test-harness.ts";

const NOW = new Date("2026-11-22T20:00:00Z");
const HASH_A = "a".repeat(64);
const HASH_B = "b0b1b2b3b4b5b6b7b8b9babbbcbdbebf";
const PLAYER_A = "aaaaaaaa-0000-4000-8000-000000000001";
const VALID_PNG = renderDemoSkinPng({ seed: 1, legacy: false });

function snapshot(
  playerUuid: string,
  capturedAt: string,
  extra: Partial<PlayerGameplaySnapshot> = {},
): PlayerGameplaySnapshot {
  return PlayerGameplaySnapshotSchema.parse({
    ...basePlayerSnapshot(playerUuid, capturedAt),
    ...extra,
  });
}

let batchSeq = 0;
function ingest(store: StormStatsStore, snaps: PlayerGameplaySnapshot[]): void {
  batchSeq += 1;
  const batch: IngestBatch = {
    schemaVersion: 3,
    batchId: `ba7cba7c-0000-4000-8000-${String(batchSeq).padStart(12, "0")}`,
    serverName: "The Storm",
    sentAt: NOW.toISOString(),
    events: [],
    playerSnapshots: snaps,
    serverSnapshot: null,
    domainSnapshots: null,
  };
  store.ingestBatch(batch);
}

describe("skinTextureHash ingest contract", () => {
  test("is the last playerSnapshotFields entry and accepts absent, null and valid values", () => {
    expect(INGEST_CONTRACT.playerSnapshotFields.at(-1)).toBe("skinTextureHash");
    expect(
      PlayerGameplaySnapshotSchema.shape.skinTextureHash.safeParse(undefined)
        .success,
    ).toBe(true);
    const base = snapshot(PLAYER_A, NOW.toISOString());
    expect("skinTextureHash" in base).toBe(false);
    expect(
      snapshot(PLAYER_A, NOW.toISOString(), { skinTextureHash: null }),
    ).toHaveProperty("skinTextureHash", null);
    expect(
      snapshot(PLAYER_A, NOW.toISOString(), { skinTextureHash: HASH_A })
        .skinTextureHash,
    ).toBe(HASH_A);
  });

  test("rejects malformed hashes", () => {
    for (const bad of [
      "",
      "abc",
      "A".repeat(32),
      "g".repeat(32),
      "a".repeat(15),
      "a".repeat(65),
      "../etc/passwd",
      `${HASH_A}.png`,
      42,
    ]) {
      expect(
        PlayerGameplaySnapshotSchema.safeParse({
          ...snapshot(PLAYER_A, NOW.toISOString()),
          skinTextureHash: bad,
        }).success,
      ).toBe(false);
    }
  });
});

describe("skin hash storage", () => {
  test("only a non-null hash updates the stored value", () => {
    const store = StormStatsStore.open(":memory:");
    try {
      const read = (): string | null =>
        store.getPlayerProfile(PLAYER_A, NOW)?.player.skinHash ?? null;

      ingest(store, [snapshot(PLAYER_A, "2026-11-22T10:00:00Z")]);
      expect(read()).toBeNull();

      ingest(store, [
        snapshot(PLAYER_A, "2026-11-22T10:01:00Z", { skinTextureHash: HASH_A }),
      ]);
      expect(read()).toBe(HASH_A);

      // Old plugin build (key absent) and a new build reporting null: both keep it.
      ingest(store, [snapshot(PLAYER_A, "2026-11-22T10:02:00Z")]);
      expect(read()).toBe(HASH_A);
      ingest(store, [
        snapshot(PLAYER_A, "2026-11-22T10:03:00Z", { skinTextureHash: null }),
      ]);
      expect(read()).toBe(HASH_A);

      // A changed skin replaces it.
      ingest(store, [
        snapshot(PLAYER_A, "2026-11-22T10:04:00Z", { skinTextureHash: HASH_B }),
      ]);
      expect(read()).toBe(HASH_B);

      // An out-of-order (stale) snapshot never rewinds it.
      ingest(store, [
        snapshot(PLAYER_A, "2026-11-22T09:00:00Z", { skinTextureHash: HASH_A }),
      ]);
      expect(read()).toBe(HASH_B);
    } finally {
      store.close();
    }
  });

  test("migrates a database that predates the column", () => {
    const db = new Database(":memory:");
    try {
      initializeSchema(db);
      db.run("ALTER TABLE players DROP COLUMN skin_texture_hash");
      db.run("DROP TABLE skin_textures");
      initializeSchema(db);
      const cols = db
        .query<{ name: string }, []>("PRAGMA table_info(players)")
        .all()
        .map((c) => c.name);
      expect(cols).toContain("skin_texture_hash");
      expect(
        db
          .query<{ c: number }, []>("SELECT COUNT(*) AS c FROM skin_textures")
          .get()?.c,
      ).toBe(0);
    } finally {
      db.close(false);
    }
  });
});

describe("validateSkinPng", () => {
  test("accepts 64x64 and 64x32, rejects everything else", () => {
    expect(validateSkinPng(VALID_PNG)).toBeNull();
    expect(
      validateSkinPng(renderDemoSkinPng({ seed: 2, legacy: true })),
    ).toBeNull();
    expect(validateSkinPng(new Uint8Array(100))).toContain("not a PNG");
    expect(validateSkinPng(new Uint8Array(4))).toContain("truncated");
    const wrongSize = encodeRgbaPng(32, 32, new Uint8Array(32 * 32 * 4));
    expect(validateSkinPng(wrongSize)).toContain("32x32");
    const tall = encodeRgbaPng(64, 128, new Uint8Array(64 * 128 * 4));
    expect(validateSkinPng(tall)).toContain("64x128");
    const oversize = new Uint8Array(MAX_SKIN_PNG_BYTES + 1);
    oversize.set(VALID_PNG);
    expect(validateSkinPng(oversize)).toContain("size cap");
  });
});

function respond(init: () => Response): TextureFetch {
  return () => Promise.resolve(init());
}

describe("createMojangSkinTexturePort", () => {
  test("maps upstream statuses and enforces the byte cap", async () => {
    const hash = HASH_A;
    const ok = await createMojangSkinTexturePort(
      respond(() => new Response(VALID_PNG)),
    ).fetchTexture(hash);
    expect(ok.kind).toBe("ok");

    expect(
      await createMojangSkinTexturePort(
        respond(() => new Response("nope", { status: 404 })),
      ).fetchTexture(hash),
    ).toEqual({ kind: "not_found" });

    const serverError = await createMojangSkinTexturePort(
      respond(() => new Response("x", { status: 503 })),
    ).fetchTexture(hash);
    expect(serverError.kind).toBe("failed");

    const streamed = await createMojangSkinTexturePort(
      respond(() => new Response(new Uint8Array(MAX_SKIN_PNG_BYTES + 1))),
    ).fetchTexture(hash);
    expect(streamed).toMatchObject({ kind: "failed" });

    const declared = await createMojangSkinTexturePort(
      respond(
        () =>
          new Response(VALID_PNG, {
            headers: { "content-length": String(MAX_SKIN_PNG_BYTES + 1) },
          }),
      ),
    ).fetchTexture(hash);
    expect(declared).toMatchObject({ kind: "failed" });
  });

  test("requests the texture URL with a timeout signal and no redirects", async () => {
    let seenUrl = "";
    let seenRedirect = "";
    let seenSignal: unknown;
    const port = createMojangSkinTexturePort((url, init) => {
      seenUrl = url;
      seenRedirect = init.redirect;
      seenSignal = init.signal;
      return Promise.resolve(new Response(VALID_PNG));
    });
    await port.fetchTexture(HASH_A);
    expect(seenUrl).toBe(`https://textures.minecraft.net/texture/${HASH_A}`);
    expect(seenRedirect).toBe("error");
    expect(seenSignal).toBeInstanceOf(AbortSignal);
  });

  test("a network error or timeout is a failure, not a throw", async () => {
    const port = createMojangSkinTexturePort(() =>
      Promise.reject(new Error("timed out")),
    );
    expect(await port.fetchTexture(HASH_A)).toEqual({
      kind: "failed",
      reason: "timed out",
    });
  });
});

type CountingPort = SkinTexturePort & { readonly calls: () => number };

function countingPort(
  answer: () => SkinTexturePortResult | Promise<SkinTexturePortResult>,
): CountingPort {
  let calls = 0;
  return {
    calls: () => calls,
    fetchTexture: async () => {
      calls += 1;
      return answer();
    },
  };
}

function storeWithPlayerSkin(hash: string): StormStatsStore {
  const store = StormStatsStore.open(":memory:");
  ingest(store, [
    snapshot(PLAYER_A, "2026-11-22T10:00:00Z", { skinTextureHash: hash }),
  ]);
  return store;
}

describe("SkinTextureService", () => {
  test("fetches once, stores, then serves from SQLite without upstream", async () => {
    const store = storeWithPlayerSkin(HASH_A);
    try {
      const port = countingPort(() => ({ kind: "ok", bytes: VALID_PNG }));
      const service = new SkinTextureService({ storage: store, port });
      const first = await service.get(HASH_A);
      expect(first).toMatchObject({ kind: "png" });
      expect(port.calls()).toBe(1);
      expect(store.getSkinTexture(HASH_A)).toEqual(VALID_PNG);
      const second = await service.get(HASH_A);
      expect(second).toMatchObject({ kind: "png" });
      expect(port.calls()).toBe(1);
    } finally {
      store.close();
    }
  });

  test("single-flights concurrent requests for one hash", async () => {
    const store = storeWithPlayerSkin(HASH_A);
    try {
      let release: (() => void) | undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const port = countingPort(async () => {
        await gate;
        return { kind: "ok", bytes: VALID_PNG };
      });
      const service = new SkinTextureService({ storage: store, port });
      const all = Promise.all([
        service.get(HASH_A),
        service.get(HASH_A),
        service.get(HASH_A),
      ]);
      release?.();
      const results = await all;
      expect(results.every((r) => r.kind === "png")).toBe(true);
      expect(port.calls()).toBe(1);
    } finally {
      store.close();
    }
  });

  test.each([
    ["non-PNG", new Uint8Array(200)],
    [
      "oversize",
      (() => {
        const big = new Uint8Array(MAX_SKIN_PNG_BYTES + 10);
        big.set(VALID_PNG);
        return big;
      })(),
    ],
    ["bad dimensions", encodeRgbaPng(16, 16, new Uint8Array(16 * 16 * 4))],
  ])(
    "rejects a %s upstream body as unavailable and stores nothing",
    async (_name, bytes) => {
      const store = storeWithPlayerSkin(HASH_A);
      try {
        const port = countingPort(() => ({ kind: "ok", bytes }));
        const service = new SkinTextureService({ storage: store, port });
        expect(await service.get(HASH_A)).toEqual({ kind: "unavailable" });
        expect(store.getSkinTexture(HASH_A)).toBeNull();
      } finally {
        store.close();
      }
    },
  );

  test("negative-caches failures and not-found for the TTL, then retries", async () => {
    const store = storeWithPlayerSkin(HASH_A);
    try {
      let nowMs = NOW.getTime();
      const failing = countingPort(() => ({ kind: "failed", reason: "boom" }));
      const service = new SkinTextureService({
        storage: store,
        port: failing,
        now: () => new Date(nowMs),
        negativeTtlMs: 600_000,
      });
      expect(await service.get(HASH_A)).toEqual({ kind: "unavailable" });
      expect(await service.get(HASH_A)).toEqual({ kind: "unavailable" });
      expect(failing.calls()).toBe(1);
      nowMs += 599_000;
      await service.get(HASH_A);
      expect(failing.calls()).toBe(1);
      nowMs += 2000;
      await service.get(HASH_A);
      expect(failing.calls()).toBe(2);

      const missing = countingPort(() => ({ kind: "not_found" }));
      const second = new SkinTextureService({
        storage: store,
        port: missing,
        now: () => new Date(nowMs),
      });
      expect(await second.get(HASH_A)).toEqual({ kind: "not_found" });
      expect(await second.get(HASH_A)).toEqual({ kind: "not_found" });
      expect(missing.calls()).toBe(1);
    } finally {
      store.close();
    }
  });

  test("never fetches a hash no player reports", async () => {
    const store = storeWithPlayerSkin(HASH_A);
    try {
      const port = countingPort(() => ({ kind: "ok", bytes: VALID_PNG }));
      const service = new SkinTextureService({ storage: store, port });
      expect(await service.get(HASH_B)).toEqual({ kind: "not_found" });
      expect(port.calls()).toBe(0);
      store.putSkinTexture(HASH_B, VALID_PNG, NOW.toISOString());
      expect(await service.get(HASH_B)).toMatchObject({ kind: "png" });
      expect(port.calls()).toBe(0);
    } finally {
      store.close();
    }
  });
});

function apps(port: SkinTexturePort) {
  const store = storeWithPlayerSkin(HASH_A);
  const skinTextures = createTestSkinTextures(store, port);
  const deps = {
    store,
    skinTextures,
    publicEnabled: () => Promise.resolve(true),
    now: () => NOW,
  };
  return {
    store,
    publicApp: createPublicApp(deps),
    staffApp: createStaffApp(deps),
  };
}

describe("head route", () => {
  test("serves a fetched PNG with immutable caching and nosniff on both listeners", async () => {
    const port = countingPort(() => ({ kind: "ok", bytes: VALID_PNG }));
    const { store, publicApp, staffApp } = apps(port);
    try {
      for (const app of [publicApp, staffApp]) {
        const response = await app.request(`/api/v1/heads/${HASH_A}.png`);
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toBe("image/png");
        expect(response.headers.get("cache-control")).toBe(
          "public, max-age=31536000, immutable",
        );
        expect(response.headers.get("x-content-type-options")).toBe("nosniff");
        expect(new Uint8Array(await response.arrayBuffer())).toEqual(VALID_PNG);
      }
      expect(port.calls()).toBe(1);
    } finally {
      store.close();
    }
  });

  test("draws an old skin without its filled-in hat layer", async () => {
    const filled = oldSkin([]);
    const port = countingPort(() => ({ kind: "ok", bytes: filled }));
    const { store, publicApp } = apps(port);
    try {
      const response = await publicApp.request(`/api/v1/heads/${HASH_A}.png`);
      const served = new Uint8Array(await response.arrayBuffer());
      expect(served).toEqual(await drawnSkin(filled));
      expect([alphaOf(served, 40, 8), alphaOf(served, 8, 8)]).toEqual([0, 255]);
    } finally {
      store.close();
    }
  });

  test("answers 400 for malformed names without touching upstream", async () => {
    const port = countingPort(() => ({ kind: "ok", bytes: VALID_PNG }));
    const { store, publicApp } = apps(port);
    try {
      for (const name of [
        "nothex.png",
        HASH_A,
        `${HASH_A}.jpg`,
        `${"A".repeat(32)}.png`,
        `${"a".repeat(65)}.png`,
        "abc.png",
      ]) {
        const response = await publicApp.request(`/api/v1/heads/${name}`);
        expect(response.status, name).toBe(400);
        expect(await response.json()).toEqual({ error: "Invalid skin hash" });
      }
      expect(port.calls()).toBe(0);
    } finally {
      store.close();
    }
  });

  test("answers 502 when upstream is unusable and 404 when it has no such texture", async () => {
    let result: SkinTexturePortResult = { kind: "failed", reason: "down" };
    const port = countingPort(() => result);
    const { store, publicApp } = apps(port);
    try {
      const bad = await publicApp.request(`/api/v1/heads/${HASH_A}.png`);
      expect(bad.status).toBe(502);
      expect(await bad.json()).toEqual({
        error: "Skin temporarily unavailable",
      });
      const again = await publicApp.request(`/api/v1/heads/${HASH_A}.png`);
      expect(again.status).toBe(502);
      expect(port.calls()).toBe(1);

      result = { kind: "not_found" };
      const unknown = await publicApp.request(`/api/v1/heads/${HASH_B}.png`);
      expect(unknown.status).toBe(404);
    } finally {
      store.close();
    }
  });

  test("is gated like every public v1 route and has its own metrics label", async () => {
    expect(classifyMetricRoute(`/api/v1/heads/${HASH_A}.png`)).toBe(
      "/api/v1/heads/:file",
    );
    const store = storeWithPlayerSkin(HASH_A);
    try {
      const app = createPublicApp({
        store,
        skinTextures: createTestSkinTextures(store),
        publicEnabled: () => Promise.resolve(false),
        now: () => NOW,
      });
      const response = await app.request(`/api/v1/heads/${HASH_A}.png`);
      expect(response.status).toBe(503);
    } finally {
      store.close();
    }
  });
});

/** A made-up 64x32 skin, filled solid but for the pixels named. */
function oldSkin(clear: readonly (readonly [number, number])[]) {
  const pixels = new Uint8Array(64 * 32 * 4).fill(254);
  pixels.fill(255, 0);
  for (const [x, y] of clear) {
    pixels[(y * 64 + x) * 4 + 3] = 0;
  }
  return encodeRgbaPng(64, 32, pixels);
}

function alphaOf(png: Uint8Array, x: number, y: number): number | undefined {
  return decodeRgbaPng(png).pixels[(y * 64 + x) * 4 + 3];
}

describe("the hat layer of a skin", () => {
  test("is dropped from an old skin with nothing see-through", async () => {
    const drawn = await drawnSkin(oldSkin([]));
    for (const [x, y] of [
      [32, 0],
      [40, 8],
      [63, 15],
    ] as const) {
      expect(alphaOf(drawn, x, y)).toBe(0);
    }
    // The face, and everything under the hat layer, stays solid.
    expect([alphaOf(drawn, 8, 8), alphaOf(drawn, 40, 16)]).toEqual([255, 255]);
  });

  test("stays when any of the right half is see-through", async () => {
    // One pixel outside the hat itself counts, as it does in the game.
    const skin = oldSkin([[60, 30]]);
    expect(await drawnSkin(skin)).toEqual(skin);
  });

  test("stays on a 64x64 skin", async () => {
    const skin = encodeRgbaPng(64, 64, new Uint8Array(64 * 64 * 4).fill(255));
    expect(await drawnSkin(skin)).toEqual(skin);
  });

  test("is judged the same for a skin with no alpha channel", async () => {
    const palette = await new Bun.Image(oldSkin([]))
      .png({ palette: true })
      .bytes();
    expect(alphaOf(await drawnSkin(palette), 40, 8)).toBe(0);
  });
});

describe("demo skins", () => {
  test("are deterministic, valid 64x64 and 64x32 PNGs with a drawn face", () => {
    const modern = renderDemoSkinPng({ seed: 99, legacy: false });
    expect(modern).toEqual(renderDemoSkinPng({ seed: 99, legacy: false }));
    expect(validateSkinPng(modern)).toBeNull();
    const legacy = renderDemoSkinPng({ seed: 99, legacy: true });
    expect(validateSkinPng(legacy)).toBeNull();
    expect(legacy).not.toEqual(modern);

    // IDAT is a zlib stream of filter-0 rows; the front face is opaque.
    const view = new DataView(modern.buffer, modern.byteOffset);
    const idatLength = view.getUint32(33);
    const raw = inflateSync(modern.subarray(41, 41 + idatLength));
    expect(raw.length).toBe(64 * (64 * 4 + 1));
    const alphaAt = (x: number, y: number): number =>
      raw[y * (64 * 4 + 1) + 1 + x * 4 + 3] ?? -1;
    expect(alphaAt(12, 10)).toBe(255);
    expect(alphaAt(9, 12)).toBe(255);
  });

  test("hashes are stable, valid, and absent for the no-skin players", () => {
    for (const player of DEMO_PLAYERS) {
      const hash = demoSkinHashFor(player.index);
      if (DEMO_NO_SKIN_PLAYER_INDEXES.has(player.index)) {
        expect(hash).toBeNull();
      } else {
        expect(hash).toMatch(/^[0-9a-f]{64}$/u);
      }
    }
    expect(demoSkinHashFor(1)).toBe(demoSkinHashFor(1));
    expect(demoSkinHashFor(1)).not.toBe(demoSkinHashFor(2));
  });

  test("the demo port serves its own hashes and 404s others", async () => {
    const port = createDemoSkinTexturePort(DEMO_PLAYERS.map((p) => p.index));
    const hash = demoSkinHashFor(1);
    expect(hash).not.toBeNull();
    const ok = await port.fetchTexture(hash ?? "");
    expect(ok.kind).toBe("ok");
    expect(await port.fetchTexture(HASH_A)).toEqual({ kind: "not_found" });
  });
});

const PLAYER_UUID_KEYS: readonly (readonly [string, string])[] = [
  ["uuid", "skinHash"],
  ["playerUuid", "skinHash"],
  ["killerUuid", "killerSkinHash"],
  ["victimUuid", "victimSkinHash"],
  ["ownerUuid", "ownerSkinHash"],
];

const RecordSchema = z.record(z.string(), z.unknown());

function collectSkinFieldGaps(
  value: unknown,
  path: string,
  gaps: string[],
): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      collectSkinFieldGaps(item, `${path}[${String(index)}]`, gaps);
    });
    return;
  }
  const parsed = RecordSchema.safeParse(value);
  if (!parsed.success) {
    return;
  }
  const record = parsed.data;
  for (const [uuidKey, skinKey] of PLAYER_UUID_KEYS) {
    if (typeof record[uuidKey] === "string" && !(skinKey in record)) {
      gaps.push(`${path}.${skinKey}`);
    }
  }
  for (const [key, child] of Object.entries(record)) {
    collectSkinFieldGaps(child, `${path}.${key}`, gaps);
  }
}

function seededApps() {
  const store = StormStatsStore.open(":memory:");
  seedDemoData(store, NOW);
  const deps = {
    store,
    skinTextures: createTestSkinTextures(store),
    publicEnabled: () => Promise.resolve(true),
    now: () => NOW,
  };
  return {
    store,
    publicApp: createPublicApp(deps),
    staffApp: createStaffApp(deps),
  };
}

function demoHashForUuid(uuid: string | null): string | null {
  const player = DEMO_PLAYERS.find((p) => playerUuidFor(p.index) === uuid);
  return player === undefined ? null : demoSkinHashFor(player.index);
}

describe("API rows carry skinHash", () => {
  test("every response row with a player uuid has its skin field", async () => {
    const { store, publicApp, staffApp } = seededApps();
    try {
      const gaps: string[] = [];
      const publicPaths = [
        "/api/v1/overview",
        "/api/v1/players?pageSize=100",
        "/api/v1/players/Jerred",
        "/api/v1/pvp",
        "/api/v1/gameplay",
        "/api/v1/progression",
        "/api/v1/seasonal",
        "/api/v1/economy",
        "/api/v1/minigames",
      ];
      for (const path of publicPaths) {
        collectSkinFieldGaps(await requestJson(publicApp, path), path, gaps);
      }
      for (const path of ["/api/staff/bounces", "/api/staff/query"]) {
        collectSkinFieldGaps(await requestJson(staffApp, path), path, gaps);
      }
      expect(gaps).toEqual([]);
    } finally {
      store.close();
    }
  });

  test("directory, profile, overview, sessions and combat rows carry the stored hash", async () => {
    const { store, publicApp } = seededApps();
    try {
      const jerredHash = demoSkinHashFor(1);
      const touristIndex = 28;
      expect(jerredHash).not.toBeNull();
      expect(DEMO_NO_SKIN_PLAYER_INDEXES.has(touristIndex)).toBe(true);

      const directory = PlayersDirectoryResponseSchema.parse(
        await requestJson(publicApp, "/api/v1/players?pageSize=100"),
      );
      const byUuid = new Map(directory.items.map((r) => [r.uuid, r.skinHash]));
      expect(byUuid.get(playerUuidFor(1))).toBe(jerredHash);
      expect(byUuid.get(playerUuidFor(touristIndex))).toBeNull();

      const profile = PlayerProfileResponseSchema.parse(
        await requestJson(publicApp, "/api/v1/players/Jerred"),
      );
      expect(profile.player.skinHash).toBe(jerredHash);
      expect(profile.recentSessions.length).toBeGreaterThan(0);
      for (const session of profile.recentSessions) {
        expect(session.skinHash).toBe(jerredHash);
      }

      const overview = ServerOverviewResponseSchema.parse(
        await requestJson(publicApp, "/api/v1/overview"),
      );
      expect(overview.onlinePlayers.length).toBeGreaterThan(0);
      for (const online of overview.onlinePlayers) {
        expect(online.skinHash).toBe(demoHashForUuid(online.uuid));
      }

      const pvp = PvpOverviewResponseSchema.parse(
        await requestJson(publicApp, "/api/v1/pvp"),
      );
      expect(pvp.recentKills.some((r) => r.killerUuid !== null)).toBe(true);
      for (const row of pvp.recentKills) {
        expect(row.killerSkinHash).toBe(demoHashForUuid(row.killerUuid));
        expect(row.victimSkinHash).toBe(demoHashForUuid(row.victimUuid));
      }
    } finally {
      store.close();
    }
  });

  test("most demo players have a skin and a few have none", () => {
    const withSkin = DEMO_PLAYERS.filter(
      (p) => demoSkinHashFor(p.index) !== null,
    );
    expect(withSkin.length).toBeGreaterThan(DEMO_PLAYERS.length / 2);
    expect(withSkin.length).toBeLessThan(DEMO_PLAYERS.length);
  });
});
