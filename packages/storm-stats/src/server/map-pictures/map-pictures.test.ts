import { beforeEach, describe, expect, test } from "vitest";
import type { Hono } from "hono";
import {
  MAP_PICTURES_API_PATH,
  MapPicturesResponseSchema,
  StoredMapPicturesSchema,
  type StoredMapPicture,
} from "@shepherdjerred/storm-stats/shared/map-pictures.ts";
import {
  createIngestApp,
  createPublicApp,
} from "@shepherdjerred/storm-stats/server/app.ts";
import { encodeRgbaPng } from "@shepherdjerred/storm-stats/server/demo/skins.ts";
import { classifyMetricRoute } from "@shepherdjerred/storm-stats/server/metrics.ts";
import { StormStatsStore } from "@shepherdjerred/storm-stats/server/store.ts";
import {
  createTestSkinTextures,
  requestJson,
} from "@shepherdjerred/storm-stats/server/test-harness.ts";

const TOKEN = "map-picture-test-token-0123456789";
const TOWN: StoredMapPicture = {
  id: "town-00000000-0000-4000-8000-000000000001",
  kind: "town",
  map: "frontier",
  name: "Testville",
  bounds: { minX: -8, minZ: -4, maxX: 0, maxZ: 0 },
  width: 8,
  height: 4,
  capturedAt: "2026-12-30T10:40:00.000Z",
  sourceDigest: "a".repeat(64),
  coverage: 1,
};

async function webpOf(shade: number, width = 8, height = 4) {
  const png = encodeRgbaPng(
    width,
    height,
    new Uint8Array(width * height * 4).fill(shade),
  );
  return await new Bun.Image(png).webp({ lossless: true }).bytes();
}

let publicApp: Hono;
let store: StormStatsStore;
let ingestApp: Hono;

function send(method: string, id = "", body?: unknown, token = TOKEN) {
  return ingestApp.request(`${MAP_PICTURES_API_PATH}${id && `/${id}`}`, {
    method,
    headers: { Authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function put(picture: StoredMapPicture, webp: Uint8Array) {
  return await send("PUT", picture.id, { ...picture, webp: webp.toBase64() });
}

/** Puts a town with land in the directory the site lists towns from. */
function addToDirectory(name: string, kind: "town" | "heritage") {
  store.read((db) =>
    db.run(
      `INSERT INTO towns_directory (name, members, claims, kind, governor_level,
         treasury, created_at, owner_name, home_world, home_x, home_z,
         active_leases, stargates)
       VALUES (?, 1, 4, ?, 1, 0, NULL, NULL, 'frontier', 0, 0, 0, 0)`,
      [name, kind],
    ),
  );
}

async function listed() {
  return MapPicturesResponseSchema.parse(
    await requestJson(publicApp, MAP_PICTURES_API_PATH),
  ).pictures;
}

beforeEach(() => {
  store = StormStatsStore.open(":memory:");
  addToDirectory("Testville", "town");
  publicApp = createPublicApp({
    store,
    skinTextures: createTestSkinTextures(store),
    publicEnabled: async () => true,
  });
  ingestApp = createIngestApp({
    store,
    ingestToken: TOKEN,
    ingestEnabled: async () => true,
    staffRetentionMode: async () => "report",
  });
});

describe("map pictures", () => {
  test("a stored picture is listed with its bounds and served from its hash", async () => {
    const webp = await webpOf(200);
    const accepted = await put(TOWN, webp);
    expect(accepted.status).toBe(204);

    const { sourceDigest: _digest, coverage: _coverage, ...described } = TOWN;
    const [picture] = await listed();
    expect(picture).toEqual({ ...described, url: expect.any(String) });

    const list = await publicApp.request(MAP_PICTURES_API_PATH);
    expect(list.headers.get("Cache-Control")).toBe("no-cache");

    const served = await publicApp.request(picture?.url ?? "");
    expect(served.status).toBe(200);
    expect(served.headers.get("Content-Type")).toBe("image/webp");
    expect(served.headers.get("Cache-Control")).toContain("immutable");
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(
      new Uint8Array(webp),
    );
  });

  test("only towns the site lists have a public picture", async () => {
    addToDirectory("Oldkeep", "heritage");
    const unlisted = {
      ...TOWN,
      id: `${TOWN.id.slice(0, -1)}2`,
      name: "Oldkeep",
    };
    const gone = { ...TOWN, id: `${TOWN.id.slice(0, -1)}3`, name: "Gonetown" };
    const world: StoredMapPicture = {
      ...TOWN,
      id: "world-frontier",
      kind: "world",
      name: "frontier",
    };
    const webp = await webpOf(200);
    for (const picture of [TOWN, unlisted, gone, world])
      await put(picture, webp);
    const pictures = await listed();
    expect(pictures.map(({ id }) => id).toSorted()).toEqual([
      TOWN.id,
      world.id,
    ]);
    // The job still reads all of them back.
    const stored = await send("GET");
    expect(
      StoredMapPicturesSchema.parse(await stored.json()).pictures,
    ).toHaveLength(4);
  });

  test("a new picture replaces the old one under a new address", async () => {
    await put(TOWN, await webpOf(200));
    const before = await listed();
    await put(TOWN, await webpOf(90));
    const after = await listed();
    expect(after).toHaveLength(1);
    expect(after[0]?.url).not.toBe(before[0]?.url);
    const old = await publicApp.request(before[0]?.url ?? "");
    expect(old.status).toBe(404);
  });

  test("the job reads back what it stored and can remove it", async () => {
    await put(TOWN, await webpOf(200));
    const response = await send("GET");
    const stored = StoredMapPicturesSchema.parse(await response.json());
    expect(stored.pictures).toEqual([TOWN]);
    const removed = await send("DELETE", TOWN.id);
    expect(removed.status).toBe(204);
    expect(await listed()).toEqual([]);
  });

  test("a broken or mislabelled picture leaves the stored one alone", async () => {
    await put(TOWN, await webpOf(200));
    const before = await listed();
    const webp = await webpOf(90);
    const png = encodeRgbaPng(8, 4, new Uint8Array(8 * 4 * 4));
    for (const refused of [
      await put(TOWN, new TextEncoder().encode("not a picture")),
      await put(TOWN, png),
      await put({ ...TOWN, width: 9 }, webp),
      await put({ ...TOWN, bounds: { ...TOWN.bounds, maxX: -8 } }, webp),
      await send("PUT", "world-frontier", { ...TOWN, webp: webp.toBase64() }),
    ])
      expect(refused.status).toBe(400);
    expect(await listed()).toEqual(before);
  });

  test("writes need the ingest token and never reach the public listener", async () => {
    for (const method of ["GET", "PUT", "DELETE"]) {
      const id = method === "GET" ? "" : TOWN.id;
      const refused = await send(method, id, undefined, "wrong");
      expect(refused.status).toBe(401);
    }
    for (const method of ["PUT", "DELETE"]) {
      const response = await publicApp.request(
        `${MAP_PICTURES_API_PATH}/${TOWN.id}`,
        { method, headers: { Authorization: `Bearer ${TOKEN}` } },
      );
      expect(response.status).toBe(404);
    }
  });

  test("picture addresses share one metrics label", () => {
    expect(classifyMetricRoute(`${MAP_PICTURES_API_PATH}/abc.webp`)).toBe(
      `${MAP_PICTURES_API_PATH}/:file`,
    );
  });
});
