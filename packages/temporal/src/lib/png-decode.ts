import { inflateSync } from "node:zlib";
import sharp from "sharp";

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

export type ParsedPng = {
  width: number;
  height: number;
  colorType: number;
  bpp: number;
  pixels: Buffer;
};

type PngRawChunks = {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
  idatParts: Buffer[];
};

function priorByte(filter: number, a: number, b: number, c: number): number {
  if (filter === 0) return 0;
  if (filter === 1) return a;
  if (filter === 2) return b;
  if (filter === 3) return Math.floor((a + b) / 2);
  if (filter === 4) {
    const p = a + b - c;
    const da = Math.abs(p - a);
    return da <= Math.abs(p - b) && da <= Math.abs(p - c)
      ? a
      : Math.abs(p - b) <= Math.abs(p - c)
        ? b
        : c;
  }
  throw new Error(`Unknown PNG filter type: ${String(filter)}`);
}

function extractPngChunks(buf: Buffer): PngRawChunks {
  if (buf.length < 8) throw new Error("Invalid PNG: file too short");
  for (let i = 0; i < 8; i++) {
    if (buf[i] !== PNG_SIGNATURE[i]) throw new Error("Invalid PNG signature");
  }
  let idx = 8;
  const state = { width: 0, height: 0, bitDepth: 0, colorType: 0 };
  const idatParts: Buffer[] = [];
  while (idx + 8 <= buf.length) {
    const len = buf.readUInt32BE(idx);
    const type = buf.toString("ascii", idx + 4, idx + 8);
    const start = idx + 8;
    const end = start + len;
    if (end + 4 > buf.length) {
      throw new Error(`Invalid PNG: chunk ${type} extends past buffer`);
    }
    switch (type) {
      case "IHDR":
        state.width = buf.readUInt32BE(start);
        state.height = buf.readUInt32BE(start + 4);
        state.bitDepth = buf.readUInt8(start + 8);
        state.colorType = buf.readUInt8(start + 9);
        break;
      case "IDAT":
        idatParts.push(buf.subarray(start, end));
        break;
      case "IEND":
        return { ...state, idatParts };
    }
    idx = end + 4;
  }
  return { ...state, idatParts };
}

function unfilterScanlines(
  raw: Buffer,
  w: number,
  h: number,
  bpp: number,
): Buffer {
  const stride = 1 + w * bpp;
  if (raw.length < h * stride) {
    throw new Error(
      `Invalid PNG: decompressed size ${String(raw.length)} less than expected ${String(h * stride)}`,
    );
  }
  const pixels = Buffer.alloc(w * h * bpp);
  for (let y = 0; y < h; y++) {
    const filter = raw[y * stride] ?? 0;
    const src = y * stride + 1;
    const dst = y * w * bpp;
    const prev = (y - 1) * w * bpp;
    for (let x = 0; x < w * bpp; x++) {
      const a = x >= bpp ? (pixels[dst + x - bpp] ?? 0) : 0;
      const b = y > 0 ? (pixels[prev + x] ?? 0) : 0;
      const c = x >= bpp && y > 0 ? (pixels[prev + x - bpp] ?? 0) : 0;
      pixels[dst + x] =
        ((raw[src + x] ?? 0) + priorByte(filter, a, b, c)) & 0xff;
    }
  }
  return pixels;
}

export function parsePngPixels(bytes: Uint8Array): ParsedPng {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  const { width, height, bitDepth, colorType, idatParts } =
    extractPngChunks(buf);
  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) {
    throw new Error(
      `Unsupported PNG: bitDepth=${String(bitDepth)}, colorType=${String(colorType)} (expected 8-bit RGB or RGBA)`,
    );
  }
  const bpp = colorType === 6 ? 4 : 3;
  const pixels = unfilterScanlines(
    inflateSync(Buffer.concat(idatParts)),
    width,
    height,
    bpp,
  );
  return { width, height, colorType, bpp, pixels };
}

export async function decodeShowcaseImagePixels(
  bytes: Uint8Array,
): Promise<ParsedPng> {
  const isPng =
    bytes.length >= PNG_SIGNATURE.length &&
    PNG_SIGNATURE.every((byte, idx) => bytes[idx] === byte);
  if (isPng) {
    return parsePngPixels(bytes);
  }
  const { data, info } = await sharp(bytes)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return {
    width: info.width,
    height: info.height,
    colorType: 6,
    bpp: 4,
    pixels: data,
  };
}
