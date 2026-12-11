import { deflateSync } from "node:zlib";
import type { SkinTexturePort } from "@shepherdjerred/storm-stats/server/skin-textures.ts";
import { createDeterministicPrng } from "@shepherdjerred/storm-stats/server/demo/prng.ts";

/**
 * Original, generated demo skins in the standard Minecraft layout. Nothing here
 * is copied from Mojang or any real player: each skin is drawn from a seeded
 * palette so the demo exercises real heads (face + hat overlay, 64x64 and
 * 64x32) without any network access.
 */

type Rgba = readonly [number, number, number, number];

const SKIN_TONES: readonly Rgba[] = [
  [247, 214, 182, 255],
  [226, 178, 134, 255],
  [190, 133, 92, 255],
  [141, 92, 62, 255],
  [98, 64, 46, 255],
  [212, 232, 170, 255],
];
const HAIR_COLORS: readonly Rgba[] = [
  [38, 26, 20, 255],
  [92, 58, 34, 255],
  [201, 148, 62, 255],
  [226, 204, 120, 255],
  [168, 48, 38, 255],
  [64, 70, 168, 255],
  [220, 220, 228, 255],
  [38, 150, 120, 255],
];
const EYE_COLORS: readonly Rgba[] = [
  [52, 110, 200, 255],
  [64, 150, 86, 255],
  [110, 70, 40, 255],
  [150, 60, 170, 255],
  [30, 30, 36, 255],
];
const SHIRT_COLORS: readonly Rgba[] = [
  [46, 134, 193, 255],
  [192, 57, 43, 255],
  [39, 174, 96, 255],
  [243, 156, 18, 255],
  [142, 68, 173, 255],
  [52, 73, 94, 255],
];
const WHITE: Rgba = [255, 255, 255, 255];
const MOUTH: Rgba = [150, 64, 64, 255];
const CLEAR: Rgba = [0, 0, 0, 0];

type HatStyle = "none" | "volume" | "cap" | "glasses" | "band";
const HAT_STYLES: readonly HatStyle[] = [
  "none",
  "volume",
  "cap",
  "glasses",
  "band",
];

export type DemoSkinSpec = {
  readonly seed: number;
  /** 64x32 legacy layout (no second-layer body); the head is identical. */
  readonly legacy: boolean;
};

/** x, y, width, height in texels. */
type Area = readonly [number, number, number, number];

class Canvas {
  readonly width = 64;
  readonly pixels: Uint8Array;

  constructor(readonly height: number) {
    this.pixels = new Uint8Array(this.width * height * 4);
  }

  rect(area: Area, color: Rgba): void {
    const [x, y, w, h] = area;
    for (let py = y; py < y + h; py += 1) {
      for (let px = x; px < x + w; px += 1) {
        if (px < this.width && py < this.height) {
          this.pixels.set(color, (py * this.width + px) * 4);
        }
      }
    }
  }
}

function pick<T>(items: readonly T[], rand: () => number): T {
  const item = items[Math.floor(rand() * items.length)];
  if (item === undefined) {
    throw new Error("demo skin palette is empty");
  }
  return item;
}

/** Face cells of the head: front (8,8) plus the five other 8x8 faces. */
const HEAD_FACES: readonly (readonly [number, number])[] = [
  [8, 0],
  [16, 0],
  [0, 8],
  [8, 8],
  [16, 8],
  [24, 8],
];

type HeadPalette = {
  readonly tone: Rgba;
  readonly hair: Rgba;
  readonly eye: Rgba;
};

function drawBaseHead(
  canvas: Canvas,
  { tone, hair, eye }: HeadPalette,
  fringe: number,
): void {
  for (const [x, y] of HEAD_FACES) {
    canvas.rect([x, y, 8, 8], tone);
  }
  // Hair on top of the head and a fringe on the front of it.
  canvas.rect([8, 0, 8, 8], hair);
  canvas.rect([0, 8, 8, 2], hair);
  canvas.rect([16, 8, 8, 2], hair);
  canvas.rect([24, 8, 8, 8], hair);
  canvas.rect([8, 8, 8, 1 + (fringe % 3)], hair);
  if (fringe % 2 === 0) {
    canvas.rect([8, 8, 1, 3], hair);
    canvas.rect([15, 8, 1, 3], hair);
  }
  // Eyes (white + iris) and mouth on the front face.
  canvas.rect([9, 12, 2, 1], WHITE);
  canvas.rect([13, 12, 2, 1], WHITE);
  canvas.rect([10, 12, 1, 1], eye);
  canvas.rect([13, 12, 1, 1], eye);
  canvas.rect([11, 14, 2, 1], MOUTH);
}

function drawHatLayer(canvas: Canvas, style: HatStyle, hair: Rgba): void {
  for (const [x, y] of HEAD_FACES) {
    canvas.rect([x + 32, y, 8, 8], CLEAR);
  }
  const dark: Rgba = [28, 28, 34, 255];
  switch (style) {
    case "none":
      break;
    case "volume":
      canvas.rect([40, 0, 8, 8], hair);
      canvas.rect([40, 8, 8, 1], hair);
      canvas.rect([32, 8, 8, 3], hair);
      canvas.rect([48, 8, 8, 3], hair);
      canvas.rect([56, 8, 8, 8], hair);
      break;
    case "cap":
      canvas.rect([40, 0, 8, 8], dark);
      canvas.rect([40, 8, 8, 2], dark);
      canvas.rect([40, 10, 8, 1], [200, 50, 50, 255]);
      canvas.rect([32, 8, 8, 2], dark);
      canvas.rect([48, 8, 8, 2], dark);
      canvas.rect([56, 8, 8, 2], dark);
      break;
    case "glasses":
      canvas.rect([40, 12, 8, 1], dark);
      canvas.rect([41, 12, 2, 1], [120, 190, 230, 200]);
      canvas.rect([45, 12, 2, 1], [120, 190, 230, 200]);
      canvas.rect([32, 12, 8, 1], dark);
      canvas.rect([48, 12, 8, 1], dark);
      break;
    case "band":
      canvas.rect([40, 9, 8, 1], [236, 190, 52, 255]);
      canvas.rect([32, 9, 8, 1], [236, 190, 52, 255]);
      canvas.rect([48, 9, 8, 1], [236, 190, 52, 255]);
      canvas.rect([56, 9, 8, 1], [236, 190, 52, 255]);
      break;
  }
}

function drawBody(
  canvas: Canvas,
  tone: Rgba,
  shirt: Rgba,
  legacy: boolean,
): void {
  const trousers: Rgba = [64, 70, 96, 255];
  canvas.rect([16, 16, 24, 16], shirt);
  canvas.rect([40, 16, 16, 16], shirt);
  canvas.rect([40, 16, 16, 4], tone);
  canvas.rect([0, 16, 16, 16], trousers);
  if (!legacy) {
    canvas.rect([16, 48, 16, 16], trousers);
    canvas.rect([32, 48, 16, 16], shirt);
    canvas.rect([32, 48, 16, 4], tone);
  }
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xff_ff_ff_ff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xed_b8_83_20 & -(crc & 1));
    }
  }
  return (crc ^ 0xff_ff_ff_ff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let index = 0; index < 4; index += 1) {
    out[4 + index] = type.codePointAt(index) ?? 0;
  }
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** A minimal 8-bit RGBA PNG encoder (filter 0, one IDAT). */
export function encodeRgbaPng(
  width: number,
  height: number,
  pixels: Uint8Array,
): Uint8Array<ArrayBuffer> {
  const header = new Uint8Array(13);
  const headerView = new DataView(header.buffer);
  headerView.setUint32(0, width);
  headerView.setUint32(4, height);
  header.set([8, 6, 0, 0, 0], 8);
  const stride = width * 4;
  const raw = new Uint8Array(height * (stride + 1));
  for (let row = 0; row < height; row += 1) {
    raw.set(
      pixels.subarray(row * stride, (row + 1) * stride),
      row * (stride + 1) + 1,
    );
  }
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", new Uint8Array(deflateSync(raw))),
    pngChunk("IEND", new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function renderDemoSkinPng(spec: DemoSkinSpec): Uint8Array<ArrayBuffer> {
  const rand = createDeterministicPrng(spec.seed);
  const tone = pick(SKIN_TONES, rand);
  const hair = pick(HAIR_COLORS, rand);
  const eye = pick(EYE_COLORS, rand);
  const shirt = pick(SHIRT_COLORS, rand);
  const hat = pick(HAT_STYLES, rand);
  const fringe = Math.floor(rand() * 6);
  const canvas = new Canvas(spec.legacy ? 32 : 64);
  drawBody(canvas, tone, shirt, spec.legacy);
  drawBaseHead(canvas, { tone, hair, eye }, fringe);
  drawHatLayer(canvas, hat, hair);
  return encodeRgbaPng(canvas.width, canvas.height, canvas.pixels);
}

/** Demo players that have no custom skin: the site shows the generated avatar. */
export const DEMO_NO_SKIN_PLAYER_INDEXES: ReadonlySet<number> = new Set([
  12, 20, 27, 28,
]);
/** Demo players whose skin is the legacy 64x32 layout. */
const DEMO_LEGACY_SKIN_PLAYER_INDEXES: ReadonlySet<number> = new Set([6, 15]);

function demoSkinSpec(playerIndex: number): DemoSkinSpec {
  return {
    seed: 4_000_000 + playerIndex * 7919,
    legacy: DEMO_LEGACY_SKIN_PLAYER_INDEXES.has(playerIndex),
  };
}

const demoHashes = new Map<number, string>();

/** 64-char lowercase hex id for a demo player's skin, or null for no skin. */
export function demoSkinHashFor(playerIndex: number): string | null {
  if (DEMO_NO_SKIN_PLAYER_INDEXES.has(playerIndex)) {
    return null;
  }
  const known = demoHashes.get(playerIndex);
  if (known !== undefined) {
    return known;
  }
  const hash = new Bun.CryptoHasher("sha256")
    .update(`storm-stats-demo-skin:${String(playerIndex)}`)
    .digest("hex");
  demoHashes.set(playerIndex, hash);
  return hash;
}

/** Serves the generated demo skins; any other hash is an upstream 404. */
export function createDemoSkinTexturePort(
  playerIndexes: readonly number[],
): SkinTexturePort {
  const byHash = new Map<string, number>();
  for (const index of playerIndexes) {
    const hash = demoSkinHashFor(index);
    if (hash !== null) {
      byHash.set(hash, index);
    }
  }
  return {
    fetchTexture(hash) {
      const index = byHash.get(hash);
      return Promise.resolve(
        index === undefined
          ? { kind: "not_found" }
          : { kind: "ok", bytes: renderDemoSkinPng(demoSkinSpec(index)) },
      );
    },
  };
}
