import { z } from "zod";
import { parsePngPixels } from "#lib/png-decode.ts";

/** The public LiveMap. BlueMap serves it from inside the Minecraft server. */
const LIVEMAP_ORIGIN = "https://livemap.ts-mc.net";
const REQUEST_TIMEOUT_MS = 20_000;
/** The Minecraft server answers these, so only two are ever in flight. */
const CONCURRENT_REQUESTS = 2;
/** Rest after each tile. Nobody is waiting for a daily job. */
const PAUSE_AFTER_TILE_MS = 100;

/** A tile covers 500 pixels; its 501st row and column repeat its neighbour. */
const TILE_PIXELS = 500;
const TILE_IMAGE_WIDTH = 501;
/** Colour on top, height and light below. */
const TILE_IMAGE_HEIGHT = 1002;

/** Blocks per pixel at each level of detail. */
export const BLOCKS_PER_PIXEL = { 1: 1, 2: 5, 3: 25 } as const;
export type Lod = keyof typeof BLOCKS_PER_PIXEL;

/** Minimum edges are inside, maximum edges are just outside. */
export type Bounds = {
  readonly minX: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxZ: number;
};

/** One rectangle of a map: RGBA colour, and terrain height in blocks. */
export type Canvas = {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
  readonly heights: Int16Array;
};

export type Town = {
  readonly id: string;
  readonly name: string;
  readonly bounds: Bounds;
};
export type MapMarkers = {
  readonly border: Bounds;
  readonly towns: readonly Town[];
};

/**
 * The Minecraft server is down, restarting or asking us to back off. The job
 * stops at once and keeps every picture it already has.
 */
export class LiveMapUnavailable extends Error {
  constructor(reason: string, options?: ErrorOptions) {
    super(reason, options);
    this.name = "LiveMapUnavailable";
  }
}

const ShapeSchema = z.array(z.object({ x: z.number(), z: z.number() })).min(3);
const MarkersSchema = z.object({
  "thestorm-border": z
    .object({
      markers: z.object({
        border: z.object({ shape: ShapeSchema }).optional(),
      }),
    })
    .optional(),
  "thestorm-towns": z
    .object({
      markers: z.record(
        z.string(),
        z.object({ label: z.string(), shape: ShapeSchema }),
      ),
    })
    .optional(),
});

/** `town-<UUID>-<piece>`; the plugin draws one marker per separate piece. */
// Never move camps into "thestorm-towns": their bare player-name labels pass TOWN_NAME.
const TOWN_MARKER = /^(town-[0-9a-f-]{36})-\d+$/u;
/**
 * A town a player named. The plugin puts shops and heritage sites in the same
 * group, labelled `Name (KIND)`.
 */
const TOWN_NAME = /^\w+$/u;

function boundsOf(points: readonly { x: number; z: number }[]): Bounds {
  const xs = points.map((point) => point.x);
  const zs = points.map((point) => point.z);
  return {
    minX: Math.floor(Math.min(...xs)),
    minZ: Math.floor(Math.min(...zs)),
    maxX: Math.ceil(Math.max(...xs)),
    maxZ: Math.ceil(Math.max(...zs)),
  };
}

export function parseMarkers(map: string, json: unknown): MapMarkers {
  const markers = MarkersSchema.parse(json);
  const border = markers["thestorm-border"]?.markers.border;
  if (border === undefined)
    // The plugin adds its markers a moment after the map starts answering.
    throw new LiveMapUnavailable(`${map} has no world border marker yet`);
  const pieces = new Map<
    string,
    { name: string; points: typeof border.shape }
  >();
  for (const [key, marker] of Object.entries(
    markers["thestorm-towns"]?.markers ?? {},
  )) {
    const id = TOWN_MARKER.exec(key)?.[1];
    if (id === undefined || !TOWN_NAME.test(marker.label)) continue;
    const town = pieces.get(id) ?? { name: marker.label, points: [] };
    town.points.push(...marker.shape);
    pieces.set(id, town);
  }
  return {
    border: boundsOf(border.shape),
    towns: [...pieces].map(([id, { name, points }]) => ({
      id,
      name,
      bounds: boundsOf(points),
    })),
  };
}

type TilePosition = { readonly x: number; readonly z: number };

/** BlueMap splits a coordinate's digits into folders: -12 is `-1/2`. */
function digitFolders(value: number): string {
  const digits = String(Math.abs(value)).split("").join("/");
  return value < 0 ? `-${digits}` : digits;
}

export function tilePath(map: string, lod: Lod, tile: TilePosition): string {
  return `maps/${map}/tiles/${String(lod)}/x${digitFolders(tile.x)}/z${digitFolders(tile.z)}.png`;
}

/** Pixel edges of `bounds` at a level of detail, rounded outwards. */
function pixelsOf(bounds: Bounds, lod: Lod): Bounds {
  const blocks = BLOCKS_PER_PIXEL[lod];
  return {
    minX: Math.floor(bounds.minX / blocks),
    minZ: Math.floor(bounds.minZ / blocks),
    maxX: Math.ceil(bounds.maxX / blocks),
    maxZ: Math.ceil(bounds.maxZ / blocks),
  };
}

/** The blocks a canvas of `bounds` really covers: whole pixels only. */
export function snapToPixels(bounds: Bounds, lod: Lod): Bounds {
  const pixels = pixelsOf(bounds, lod);
  const blocks = BLOCKS_PER_PIXEL[lod];
  return {
    minX: pixels.minX * blocks,
    minZ: pixels.minZ * blocks,
    maxX: pixels.maxX * blocks,
    maxZ: pixels.maxZ * blocks,
  };
}

function copyTile(
  png: Uint8Array,
  tile: TilePosition,
  area: Bounds,
  canvas: Canvas,
): void {
  const image = parsePngPixels(png);
  if (
    image.width !== TILE_IMAGE_WIDTH ||
    image.height !== TILE_IMAGE_HEIGHT ||
    image.bpp !== 4
  )
    throw new Error(
      `Unexpected LiveMap tile of ${String(image.width)}x${String(image.height)}`,
    );
  const { pixels } = image;
  const left = Math.max(area.minX, tile.x * TILE_PIXELS);
  const right = Math.min(area.maxX, (tile.x + 1) * TILE_PIXELS);
  const top = Math.max(area.minZ, tile.z * TILE_PIXELS);
  const bottom = Math.min(area.maxZ, (tile.z + 1) * TILE_PIXELS);
  const stride = TILE_IMAGE_WIDTH * 4;
  for (let line = top; line < bottom; line++) {
    const row = (line - tile.z * TILE_PIXELS) * stride;
    const from = row + (left - tile.x * TILE_PIXELS) * 4;
    const to = (line - area.minZ) * canvas.width + (left - area.minX);
    const length = right - left;
    canvas.rgba.set(pixels.subarray(from, from + length * 4), to * 4);
    const data = from + (TILE_IMAGE_HEIGHT / 2) * stride;
    for (let i = 0; i < length; i++)
      // Green and blue hold the height as a signed 16-bit number.
      canvas.heights[to + i] = pixels.readInt16BE(data + i * 4 + 1);
  }
}

export type LiveMapOptions = {
  readonly fetchFn: typeof fetch;
  readonly signal: AbortSignal;
  readonly pause: (milliseconds: number) => Promise<unknown>;
  readonly onRequest?: (path: string) => void;
};

/** Reads one map at a time and asks for each tile at most once. */
export class LiveMap {
  readonly #options: LiveMapOptions;
  readonly #tiles = new Map<string, Uint8Array | null>();
  #requests = 0;

  constructor(options: LiveMapOptions) {
    this.#options = options;
  }

  get requests(): number {
    return this.#requests;
  }

  /** Forgets the tiles of the map just finished. */
  forgetTiles(): void {
    this.#tiles.clear();
  }

  async markers(map: string): Promise<MapMarkers> {
    // `no-store`, so this fails when the server is down even while Cloudflare
    // still has old tiles.
    const response = await this.#get(`maps/${map}/live/markers.json`);
    if (response.status !== 200)
      throw new LiveMapUnavailable(`${map} markers answered 204`);
    const body = await this.#attempt(async () => {
      // parseMarkers checks the shape with its schema.
      const json: unknown = await response.json();
      return json;
    });
    return parseMarkers(map, body);
  }

  /** Draws `bounds` from its tiles. Missing tiles stay transparent. */
  async canvas(map: string, bounds: Bounds, lod: Lod): Promise<Canvas> {
    const area = pixelsOf(bounds, lod);
    const width = area.maxX - area.minX;
    const height = area.maxZ - area.minZ;
    const canvas: Canvas = {
      width,
      height,
      rgba: new Uint8Array(width * height * 4),
      heights: new Int16Array(width * height),
    };
    const tiles: TilePosition[] = [];
    const end = {
      x: Math.ceil(area.maxX / TILE_PIXELS),
      z: Math.ceil(area.maxZ / TILE_PIXELS),
    };
    for (let row = Math.floor(area.minZ / TILE_PIXELS); row < end.z; row++)
      for (let col = Math.floor(area.minX / TILE_PIXELS); col < end.x; col++)
        tiles.push({ x: col, z: row });
    // The lanes share one iterator, so each takes the next tile when it is free.
    const queue = tiles.values();
    let failed = false;
    const lane = async () => {
      try {
        for (const tile of queue) {
          if (failed) return;
          const png = await this.#tile(tilePath(map, lod, tile));
          if (png !== null) copyTile(png, tile, area, canvas);
        }
      } catch (error) {
        failed = true;
        throw error;
      }
    };
    // Waits for the other lane too, so no request outlives a stopped run.
    const lanes = await Promise.allSettled(
      Array.from({ length: CONCURRENT_REQUESTS }, lane),
    );
    const failure = lanes.find((result) => result.status === "rejected");
    if (failure !== undefined) throw failure.reason;
    return canvas;
  }

  async #tile(path: string): Promise<Uint8Array | null> {
    const known = this.#tiles.get(path);
    if (known !== undefined) return known;
    const response = await this.#get(path);
    const bytes = await this.#attempt(() => response.bytes());
    const tile = response.status === 204 || bytes.length === 0 ? null : bytes;
    this.#tiles.set(path, tile);
    await this.#options.pause(PAUSE_AFTER_TILE_MS);
    return tile;
  }

  /** Answers 200 or 204; anything else means the server is not well. */
  async #get(path: string): Promise<Response> {
    const { fetchFn, signal, onRequest } = this.#options;
    signal.throwIfAborted();
    this.#requests++;
    onRequest?.(path);
    const response = await this.#attempt(() =>
      fetchFn(`${LIVEMAP_ORIGIN}/${path}`, {
        headers: { "User-Agent": "storm-map-pictures" },
        redirect: "error",
        signal: AbortSignal.any([
          signal,
          AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        ]),
      }),
    );
    if (response.status !== 200 && response.status !== 204) {
      await response.body?.cancel();
      throw new LiveMapUnavailable(
        `${path} answered HTTP ${String(response.status)}`,
      );
    }
    return response;
  }

  /** A connection that fails or drops halfway also means "not available". */
  async #attempt<T>(read: () => Promise<T>): Promise<T> {
    try {
      return await read();
    } catch (error) {
      this.#options.signal.throwIfAborted();
      throw new LiveMapUnavailable("The LiveMap did not answer", {
        cause: error,
      });
    }
  }
}
