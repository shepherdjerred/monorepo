import { deflateSync, inflateSync } from "node:zlib";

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

const SIGNATURE_BYTES = 8;
const CHUNK_OVERHEAD = 12;
const BYTES_PER_PIXEL = 4;

/** PNG's Paeth predictor: whichever neighbour is closest to `a + b - c`. */
function paeth(left: number, up: number, upLeft: number): number {
  const estimate = left + up - upLeft;
  const byLeft = Math.abs(estimate - left);
  const byUp = Math.abs(estimate - up);
  const byUpLeft = Math.abs(estimate - upLeft);
  if (byLeft <= byUp && byLeft <= byUpLeft) {
    return left;
  }
  return byUp <= byUpLeft ? up : upLeft;
}

function predict(
  filter: number,
  left: number,
  up: number,
  upLeft: number,
): number {
  switch (filter) {
    case 0:
      return 0;
    case 1:
      return left;
    case 2:
      return up;
    case 3:
      return (left + up) >> 1;
    case 4:
      return paeth(left, up, upLeft);
    default:
      throw new Error(`unknown PNG filter ${String(filter)}`);
  }
}

/**
 * The pixels of an 8-bit RGBA, non-interlaced PNG, which is the only layout
 * `Bun.Image` writes. Anything else throws.
 */
export function decodeRgbaPng(png: Uint8Array): {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;
} {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (png[24] !== 8 || png[25] !== 6 || png[28] !== 0) {
    throw new Error("PNG is not 8-bit RGBA without interlacing");
  }
  const data: Uint8Array[] = [];
  for (let at = SIGNATURE_BYTES; at < png.length;) {
    const length = view.getUint32(at);
    const type = new TextDecoder().decode(png.subarray(at + 4, at + 8));
    if (type === "IDAT") {
      data.push(png.subarray(at + 8, at + 8 + length));
    }
    at += CHUNK_OVERHEAD + length;
  }
  const stride = width * BYTES_PER_PIXEL;
  const raw = inflateSync(Buffer.concat(data), {
    maxOutputLength: height * (stride + 1),
  });
  const pixels = new Uint8Array(height * stride);
  for (let index = 0; index < pixels.length; index += 1) {
    const row = Math.floor(index / stride);
    const column = index % stride;
    const hasLeft = column >= BYTES_PER_PIXEL;
    const left = hasLeft ? (pixels[index - BYTES_PER_PIXEL] ?? 0) : 0;
    const up = pixels[index - stride] ?? 0;
    const upLeft = hasLeft
      ? (pixels[index - stride - BYTES_PER_PIXEL] ?? 0)
      : 0;
    const filter = raw[row * (stride + 1)] ?? 0;
    const value = raw[row * (stride + 1) + 1 + column] ?? 0;
    pixels[index] = value + predict(filter, left, up, upLeft);
  }
  return { width, height, pixels };
}
