import { mkdir } from "node:fs/promises";
import path from "node:path";
import { deflateSync } from "node:zlib";

const CRC_POLY = 0xed_b8_83_20;
const CRC_INIT = 0xff_ff_ff_ff;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) === 1 ? CRC_POLY ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = CRC_INIT;
  for (const byte of bytes) {
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ CRC_INIT) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const length = data.byteLength;
  const out = new Uint8Array(12 + length);
  const view = new DataView(out.buffer);
  view.setUint32(0, length, false);
  for (let i = 0; i < 4; i += 1) {
    out[4 + i] = type.codePointAt(i) ?? 0;
  }
  out.set(data, 8);
  view.setUint32(8 + length, crc32(out.subarray(4, 8 + length)), false);
  return out;
}

function encodeRgbaPng(
  width: number,
  height: number,
  rgba: Uint8Array,
): Uint8Array {
  const stride = width * 4;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const compressed = new Uint8Array(deflateSync(raw, { level: 9 }));
  const chunks = [
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", new Uint8Array(0)),
  ];
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

function badgeDistance(px: number, py: number, size: number): number {
  const pad = size * 0.06;
  const corner = size * 0.22;
  const cx = Math.max(pad + corner, Math.min(px, size - pad - corner));
  const cy = Math.max(pad + corner, Math.min(py, size - pad - corner));
  return Math.hypot(px - cx, py - cy) - corner;
}

function isViewfinderCorner(nx: number, ny: number): boolean {
  const inOuter = nx >= 0.22 && nx <= 0.78 && ny >= 0.22 && ny <= 0.74;
  const inInner = nx >= 0.3 && nx <= 0.7 && ny >= 0.3 && ny <= 0.66;
  if (!inOuter || inInner) return false;
  return nx < 0.42 || nx > 0.58 || ny < 0.42 || ny > 0.56;
}

function isBubbleTail(nx: number, ny: number): boolean {
  return (
    nx >= 0.28 &&
    nx <= 0.42 &&
    ny >= 0.72 &&
    ny <= 0.84 &&
    nx - 0.28 <= (0.84 - ny) * 1.1
  );
}

function sampleGlyphRgb(
  nx: number,
  ny: number,
  bg: readonly [number, number, number],
): readonly [number, number, number] {
  const pinDist = Math.hypot(nx - 0.5, ny - 0.48);
  const isPinRing = pinDist <= 0.14 && pinDist >= 0.085;

  if (isPinRing || isViewfinderCorner(nx, ny) || isBubbleTail(nx, ny)) {
    return [255, 255, 255];
  }
  return pinDist < 0.085 ? [244, 185, 74] : bg;
}

/**
 * Renders a crisp emerald rounded-square badge (#176b4d) with a white
 * viewfinder frame and amber feedback pin matching the Hub/Tracker palette.
 */
function renderIconRgba(size: number): Uint8Array {
  const pixels = new Uint8Array(size * size * 4);
  const pad = size * 0.06;

  for (let y = 0; y < size; y += 1) {
    const t = y / Math.max(1, size - 1);
    const bg: readonly [number, number, number] = [
      Math.round(27 * (1 - t) + 18 * t),
      Math.round(122 * (1 - t) + 84 * t),
      Math.round(88 * (1 - t) + 60 * t),
    ];
    for (let x = 0; x < size; x += 1) {
      const px = x + 0.5;
      const py = y + 0.5;
      const dist = badgeDistance(px, py, size);
      const outside =
        px < pad ||
        px > size - pad ||
        py < pad ||
        py > size - pad ||
        dist > 0.5;
      if (outside) continue;

      const [r, g, b] = sampleGlyphRgb(px / size, py / size, bg);
      const alpha = dist <= -0.5 ? 255 : Math.round((0.5 - dist) * 255);
      const idx = (y * size + x) * 4;
      pixels[idx] = r;
      pixels[idx + 1] = g;
      pixels[idx + 2] = b;
      pixels[idx + 3] = alpha;
    }
  }

  return pixels;
}

export async function generateExtensionIcons(outDir: string): Promise<void> {
  const iconsDir = path.join(outDir, "icons");
  await mkdir(iconsDir, { recursive: true });
  for (const size of [16, 32, 48, 128] as const) {
    const png = encodeRgbaPng(size, size, renderIconRgba(size));
    await Bun.write(path.join(iconsDir, `icon-${String(size)}.png`), png);
  }
}

if (import.meta.main) {
  const target = path.resolve(import.meta.dir, "../dist");
  await generateExtensionIcons(target);
}
