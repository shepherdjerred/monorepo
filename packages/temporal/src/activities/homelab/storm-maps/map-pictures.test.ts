import { deflateSync } from "node:zlib";
import { describe, expect, test } from "vitest";
import { parsePngPixels } from "#lib/png-decode.ts";
import {
  LiveMap,
  LiveMapUnavailable,
  parseMarkers,
  snapToPixels,
  tilePath,
  type Bounds,
  type Canvas,
} from "./livemap.ts";
import {
  drawStormMapPictures,
  missesGround,
  townJob,
  worldJob,
  type StormMapPicturesResult,
} from "./map-pictures.ts";
import { coverageOf, render } from "./render.ts";
import type { StoredPicture } from "./stats-pictures.ts";

const VOID = [20, 24, 28] as const;
const TOWN_ID = "town-00000000-0000-4000-8000-000000000001";

function pngChunk(type: string, data: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length);
  head.write(type, 4);
  return Buffer.concat([head, data, Buffer.alloc(4)]);
}

/** A LiveMap tile of one colour on flat ground. */
function tilePng(red: number, alpha = 255): Uint8Array {
  const raw = Buffer.alloc(1002 * (1 + 501 * 4));
  for (let y = 0; y < 501; y++)
    for (let x = 0; x < 501; x++) {
      const at = y * (1 + 501 * 4) + 1 + x * 4;
      raw[at] = red;
      raw[at + 3] = alpha;
    }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(501, 0);
  header.writeUInt32BE(1002, 4);
  header.set([8, 6], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}
const GROUND = tilePng(100);
const CHANGED = tilePng(180);

const square = (from: number, to: number) => [
  { x: from, z: from },
  { x: to, z: from },
  { x: to, z: to },
  { x: from, z: to },
];
function markers(withTown: boolean) {
  return {
    "thestorm-border": { markers: { border: { shape: square(-300, 300) } } },
    "thestorm-towns": {
      markers: withTown
        ? {
            [`${TOWN_ID}-0`]: { label: "Testville", shape: square(0, 16) },
            [`${TOWN_ID}-1`]: { label: "Testville", shape: square(32, 48) },
          }
        : {},
    },
  };
}

type Answer = (path: string) => Response | undefined;

/** A small LiveMap and picture store. Only Frontier has a town. */
function world() {
  const stored = new Map<string, StoredPicture>();
  const images = new Map<string, Uint8Array>();
  let inFlight = 0;
  const seen: { paths: string[]; mostInFlight: number } = {
    paths: [],
    mostInFlight: 0,
  };
  const run = async (
    answer?: Answer,
    options: { enabled?: boolean; town?: boolean } = {},
  ): Promise<StormMapPicturesResult> => {
    seen.paths = [];
    return await drawStormMapPictures({
      enabled: async () => options.enabled ?? true,
      store: {
        list: async () => [...stored.values()],
        put: async (picture, webp) => {
          stored.set(picture.id, picture);
          images.set(picture.id, webp);
        },
        remove: async (id) => {
          stored.delete(id);
        },
      },
      fetchFn: Object.assign(
        async (input: string | URL | Request) => {
          const path = new URL(
            input instanceof Request ? input.url : input,
          ).pathname.slice(1);
          seen.paths.push(path);
          inFlight++;
          seen.mostInFlight = Math.max(seen.mostInFlight, inFlight);
          await Promise.resolve();
          inFlight--;
          return (
            answer?.(path) ??
            (path.endsWith("markers.json")
              ? Response.json(
                  markers(
                    (options.town ?? true) && path.includes("/frontier/"),
                  ),
                )
              : new Response(GROUND))
          );
        },
        { preconnect: fetch.preconnect },
      ),
      signal: new AbortController().signal,
      now: () => new Date("2026-12-30T10:50:00Z"),
      pause: () => Promise.resolve(),
    });
  };
  return { stored, images, seen, run };
}

describe("reading the LiveMap", () => {
  test("splits tile coordinates into folders", () => {
    expect(tilePath("frontier", 1, { x: -12, z: 305 })).toBe(
      "maps/frontier/tiles/1/x-1/2/z3/0/5.png",
    );
  });

  test("reads the border and joins a town's pieces, without shops or heritage", () => {
    const json = markers(true);
    Object.assign(json["thestorm-towns"].markers, {
      "town-00000000-0000-4000-8000-000000000002-0": {
        label: "Old Shop (HERITAGE)",
        shape: square(0, 5),
      },
    });
    expect(parseMarkers("frontier", json)).toEqual({
      border: { minX: -300, minZ: -300, maxX: 300, maxZ: 300 },
      towns: [
        {
          id: TOWN_ID,
          name: "Testville",
          bounds: { minX: 0, minZ: 0, maxX: 48, maxZ: 48 },
        },
      ],
    });
  });

  // A camp's claims carry bare player names, which read like town names.
  test("never takes a marker from the camps set", () => {
    const camps = {
      "thestorm-camps": {
        markers: {
          "camp-00000000-0000-4000-8000-000000000003-p-0-0": {
            label: "SamplePlayer",
            shape: square(0, 16),
          },
          "town-00000000-0000-4000-8000-000000000004-0": {
            label: "SamplePlayer",
            shape: square(64, 80),
          },
        },
      },
    };
    const { towns } = parseMarkers("frontier", { ...markers(true), ...camps });
    expect(towns.map(({ name }) => name)).toEqual(["Testville"]);
  });

  test("a map without its border is still starting", () => {
    expect(() => parseMarkers("frontier", {})).toThrow(LiveMapUnavailable);
  });
});

const border = (radius: number): Bounds => ({
  minX: -radius,
  minZ: -radius,
  maxX: radius,
  maxZ: radius,
});

describe("framing", () => {
  test("follows the border and picks tiles fine enough for the picture", () => {
    expect(worldJob("frontier", VOID, border(8000))).toMatchObject({
      bounds: border(8000),
      lod: 2,
    });
    expect(worldJob("creative", VOID, border(1500)).lod).toBe(1);
  });

  test("bounds always describe whole pixels", () => {
    expect(snapToPixels({ minX: -7, minZ: 1, maxX: 6, maxZ: 5 }, 2)).toEqual({
      minX: -10,
      minZ: 0,
      maxX: 10,
      maxZ: 5,
    });
  });

  test("a small town gets its surroundings and stays centred", () => {
    const { bounds } = townJob("frontier", VOID, {
      id: TOWN_ID,
      name: "Testville",
      bounds: { minX: 100, minZ: 100, maxX: 116, maxZ: 116 },
    });
    expect(bounds.maxX - bounds.minX).toBe(300);
    expect((bounds.minX + bounds.maxX) / 2).toBe(108);
    expect((bounds.minZ + bounds.maxZ) / 2).toBe(108);
  });
});

test("a slope facing north-west is lit and undrawn ground shows the background", async () => {
  // Three by three: flat, then a step up at the last pixel; one pixel undrawn.
  const canvas: Canvas = {
    width: 3,
    height: 3,
    rgba: new Uint8Array(
      Array.from({ length: 9 }, (_, i) =>
        i === 2 ? [0, 0, 0, 0] : [100, 100, 100, 255],
      ).flat(),
    ),
    heights: new Int16Array([0, 0, 0, 0, 0, 0, 0, 0, 3]),
  };
  expect(coverageOf(canvas)).toBeCloseTo(8 / 9);
  const { webp } = await render(canvas, {
    blocksPerPixel: 1,
    background: VOID,
    maxWidth: 1600,
    lossless: true,
  });
  const { pixels, bpp } = parsePngPixels(
    await new Bun.Image(webp).png().bytes(),
  );
  const at = (index: number) => [
    ...pixels.subarray(index * bpp, index * bpp + 3),
  ];
  expect(at(4)).toEqual([100, 100, 100]);
  expect(at(8)).toEqual([118, 118, 118]);
  expect(at(2)).toEqual([...VOID]);
});

describe("a run", () => {
  test("draws everything once, then only what changed", async () => {
    const { stored, images, seen, run } = world();
    const first = await run();
    expect(first).toMatchObject({
      status: "completed",
      drawn: 6,
      unchanged: 0,
      refused: [],
    });
    expect(first.requests).toBe(seen.paths.length);
    expect(new Set(seen.paths).size).toBe(seen.paths.length);
    expect(seen.mostInFlight).toBeLessThanOrEqual(2);
    expect(stored.get("world-frontier")).toMatchObject({
      kind: "world",
      bounds: { minX: -300, minZ: -300, maxX: 300, maxZ: 300 },
      width: 600,
      height: 600,
      coverage: 1,
    });
    const size = await new Bun.Image(
      images.get(TOWN_ID) ?? new Uint8Array(),
    ).metadata();
    const town = stored.get(TOWN_ID);
    expect(size).toEqual({
      format: "webp",
      width: town?.width,
      height: town?.height,
    });

    const second = await run();
    expect(second).toMatchObject({ drawn: 0, unchanged: 6 });
    expect(seen.paths.filter((path) => path.includes("/tiles/1/"))).toEqual([]);

    const third = await run((path) =>
      path.includes("/skylands/tiles") ? new Response(CHANGED) : undefined,
    );
    expect(third).toMatchObject({ drawn: 1, unchanged: 5 });
  });

  test("empty tiles at the edge are normal", async () => {
    const { stored, run } = world();
    const result = await run((path) =>
      path.endsWith("/frontier/tiles/1/x-1/z-1.png")
        ? new Response(null, { status: 204 })
        : undefined,
    );
    expect(result).toMatchObject({ status: "completed", refused: [] });
    expect(stored.get("world-frontier")?.coverage).toBeCloseTo(0.75);
  });

  test("a mostly empty picture never replaces a good one", async () => {
    const { stored, run } = world();
    await run();
    const before = new Map(stored);
    const result = await run((path) =>
      path.includes("/world/tiles/")
        ? new Response(null, { status: 204 })
        : undefined,
    );
    expect(result).toMatchObject({ drawn: 0, refused: ["world-world"] });
    expect(stored).toEqual(before);
  });

  test("losing a tenth of the ground is suspect only within the same bounds", () => {
    const bounds = { minX: 0, minZ: 0, maxX: 10, maxZ: 10 };
    expect(missesGround(bounds, 0.71, { bounds, coverage: 0.78 })).toBe(false);
    expect(missesGround(bounds, 0.69, { bounds, coverage: 0.78 })).toBe(true);
    const grown = { ...bounds, maxX: 20 };
    expect(missesGround(grown, 0.69, { bounds, coverage: 0.78 })).toBe(false);
    expect(missesGround(bounds, 0.49, undefined)).toBe(true);
  });

  test.each([
    ["an error status", () => new Response("", { status: 502 })],
    [
      "a dropped connection",
      () => {
        throw new TypeError("socket closed");
      },
    ],
  ])("stops at once on %s and keeps what it has", async (_, fail) => {
    const { stored, seen, run } = world();
    await run();
    const before = new Map(stored);
    const result = await run((path) =>
      path.includes("/map2/tiles/") ? fail() : undefined,
    );
    expect(result).toMatchObject({ status: "stopped", drawn: 0, removed: 0 });
    // The second lane may already have had a request in flight.
    expect(
      seen.paths.filter((path) => path.includes("/map2/tiles/")).length,
    ).toBeLessThanOrEqual(2);
    expect(seen.paths.some((path) => path.includes("/creative/"))).toBe(false);
    expect(stored).toEqual(before);
  });

  test("a failed tile stops the other lane before the canvas fails", async () => {
    const held = Promise.withResolvers<Response>();
    let requests = 0;
    let settled = false;
    const liveMap = new LiveMap({
      fetchFn: Object.assign(
        async () =>
          ++requests === 1
            ? new Response("", { status: 503 })
            : await held.promise,
        { preconnect: fetch.preconnect },
      ),
      signal: new AbortController().signal,
      pause: () => Promise.resolve(),
    });
    // Four tiles, so two are still waiting when the first one fails.
    const draw = async () => {
      try {
        return await liveMap.canvas("frontier", border(300), 1);
      } finally {
        settled = true;
      }
    };
    const drawing = draw();
    const failure = expect(drawing).rejects.toThrow(LiveMapUnavailable);
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    expect(settled).toBe(false);
    held.resolve(new Response(GROUND));
    await failure;
    expect(requests).toBe(2);
  });

  test("a broken tile fails the run without storing that picture", async () => {
    const { stored, run } = world();
    await expect(
      run((path) =>
        path.includes("/frontier/tiles/")
          ? new Response(GROUND.subarray(0, 200))
          : undefined,
      ),
    ).rejects.toThrow("Invalid PNG");
    expect(stored.size).toBe(0);
  });

  test("removes a deleted town, but not when no town is on the map at all", async () => {
    const { stored, run } = world();
    await run();
    const gone = `${TOWN_ID.slice(0, -1)}9`;
    const town = stored.get(TOWN_ID);
    if (town === undefined) throw new Error("The town was not drawn");
    stored.set(gone, { ...town, id: gone });
    expect(await run(undefined, { town: false })).toMatchObject({ removed: 0 });
    expect(stored.has(gone)).toBe(true);
    expect(await run()).toMatchObject({ removed: 1 });
    expect(stored.has(gone)).toBe(false);
    expect(stored.has(TOWN_ID)).toBe(true);
  });

  test("asks for nothing while the flag is off", async () => {
    const { seen, run } = world();
    expect(await run(undefined, { enabled: false })).toMatchObject({
      status: "disabled",
      requests: 0,
    });
    expect(seen.paths).toEqual([]);
  });
});
