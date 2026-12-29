import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { crc32, deflateSync } from "node:zlib";

type Rgb = readonly [number, number, number];

type SplashTheme = {
  readonly id: "light" | "dark";
  readonly bg: Rgb;
  readonly accent: Rgb;
  readonly ink: Rgb;
};

type SplashSize = {
  readonly width: number;
  readonly height: number;
  readonly deviceWidth: number;
  readonly deviceHeight: number;
  readonly scale: number;
  readonly label: string;
};

const PNG_SIGNATURE = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
const RAMP_STEPS = 16;
const EYE_CENTER_Y = 2.9464285714;
const EYE_RADIUS = 9.9464285714;

const THEMES: readonly SplashTheme[] = [
  {
    id: "light",
    bg: [0xfb, 0xfa, 0xf6],
    accent: [0xd9, 0x6b, 0x43],
    ink: [0x1d, 0x1b, 0x18],
  },
  {
    id: "dark",
    bg: [0x19, 0x18, 0x16],
    accent: [0xe0, 0x7b, 0x55],
    ink: [0xec, 0xe8, 0xe1],
  },
];

const SIZES: readonly SplashSize[] = [
  {
    width: 1320,
    height: 2868,
    deviceWidth: 440,
    deviceHeight: 956,
    scale: 3,
    label: "iPhone 16 Pro Max / 17 Pro Max",
  },
  {
    width: 1206,
    height: 2622,
    deviceWidth: 402,
    deviceHeight: 874,
    scale: 3,
    label: "iPhone 16 Pro / 17 Pro",
  },
  {
    width: 1290,
    height: 2796,
    deviceWidth: 430,
    deviceHeight: 932,
    scale: 3,
    label: "iPhone 15/16 Plus & 14/15 Pro Max",
  },
  {
    width: 1179,
    height: 2556,
    deviceWidth: 393,
    deviceHeight: 852,
    scale: 3,
    label: "iPhone 14 Pro / 15 / 16",
  },
  {
    width: 1170,
    height: 2532,
    deviceWidth: 390,
    deviceHeight: 844,
    scale: 3,
    label: "iPhone 12 / 13 / 14",
  },
];

function lerpChannel(from: number, to: number, t: number): number {
  return Math.round(from + (to - from) * t);
}

function buildPalette(theme: SplashTheme): Uint8Array {
  const entries = 1 + RAMP_STEPS * 2;
  const plte = new Uint8Array(entries * 3);
  plte[0] = theme.bg[0];
  plte[1] = theme.bg[1];
  plte[2] = theme.bg[2];

  for (let i = 1; i <= RAMP_STEPS; i += 1) {
    const t = i / RAMP_STEPS;
    const accentOff = i * 3;
    plte[accentOff] = lerpChannel(theme.bg[0], theme.accent[0], t);
    plte[accentOff + 1] = lerpChannel(theme.bg[1], theme.accent[1], t);
    plte[accentOff + 2] = lerpChannel(theme.bg[2], theme.accent[2], t);

    const inkOff = (RAMP_STEPS + i) * 3;
    plte[inkOff] = lerpChannel(theme.bg[0], theme.ink[0], t);
    plte[inkOff + 1] = lerpChannel(theme.bg[1], theme.ink[1], t);
    plte[inkOff + 2] = lerpChannel(theme.bg[2], theme.ink[2], t);
  }
  return plte;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function roundedBoxSdf(
  u: number,
  v: number,
  halfExtent: number,
  radius: number,
): number {
  const qx = Math.abs(u) - (halfExtent - radius);
  const qy = Math.abs(v) - (halfExtent - radius);
  return (
    Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) +
    Math.min(Math.max(qx, qy), 0) -
    radius
  );
}

function sampleEmblemPixel(u: number, v: number, aaWidth: number): number {
  const dLens = Math.max(
    Math.hypot(u, v + EYE_CENTER_Y) - EYE_RADIUS,
    Math.hypot(u, v - EYE_CENTER_Y) - EYE_RADIUS,
  );
  const eyeStroke = Math.abs(dLens) - 0.86;
  const ringStroke = Math.abs(Math.hypot(u, v) - 3.4) - 0.84;
  const accentSdf = Math.min(eyeStroke, ringStroke);
  const accentAlpha = clamp01(0.5 - accentSdf / aaWidth);

  const pupilAlpha = clamp01(0.5 - (Math.hypot(u, v) - 1.38) / aaWidth);
  const frameStroke = Math.abs(roundedBoxSdf(u, v, 12.6, 3.8)) - 0.24;
  const frameAlpha = clamp01(0.5 - frameStroke / aaWidth) * 0.16;
  const inkAlpha = Math.max(pupilAlpha, frameAlpha);

  if (accentAlpha >= inkAlpha && accentAlpha > 0.02) {
    return Math.max(
      1,
      Math.min(RAMP_STEPS, Math.round(accentAlpha * RAMP_STEPS)),
    );
  }
  if (inkAlpha > 0.02) {
    return (
      RAMP_STEPS +
      Math.max(1, Math.min(RAMP_STEPS, Math.round(inkAlpha * RAMP_STEPS)))
    );
  }
  return 0;
}

function renderIndexedScanlines(width: number, height: number): Uint8Array {
  const stride = width + 1;
  const raw = new Uint8Array(stride * height);
  const emblemUnits = 24;
  const emblemPx = Math.round(Math.min(width, height) * 0.22);
  const scale = emblemPx / emblemUnits;
  const aaWidth = 1.1 / scale;
  const cx = width / 2;
  const cy = height / 2;
  const halfBound = Math.ceil(13.8 * scale);

  const minY = Math.max(0, Math.floor(cy - halfBound));
  const maxY = Math.min(height - 1, Math.ceil(cy + halfBound));
  const minX = Math.max(0, Math.floor(cx - halfBound));
  const maxX = Math.min(width - 1, Math.ceil(cx + halfBound));

  for (let y = minY; y <= maxY; y += 1) {
    const v = (y + 0.5 - cy) / scale;
    const rowOffset = y * stride + 1;
    for (let x = minX; x <= maxX; x += 1) {
      const u = (x + 0.5 - cx) / scale;
      const paletteIndex = sampleEmblemPixel(u, v, aaWidth);
      if (paletteIndex !== 0) {
        raw[rowOffset + x] = paletteIndex;
      }
    }
  }
  return raw;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length, false);
  chunk[4] = type.codePointAt(0) ?? 0;
  chunk[5] = type.codePointAt(1) ?? 0;
  chunk[6] = type.codePointAt(2) ?? 0;
  chunk[7] = type.codePointAt(3) ?? 0;
  chunk.set(data, 8);
  const checksum = crc32(chunk.subarray(4, 8 + data.length)) >>> 0;
  view.setUint32(8 + data.length, checksum, false);
  return chunk;
}

function encodeIndexedPng(
  width: number,
  height: number,
  palette: Uint8Array,
  scanlines: Uint8Array,
): Uint8Array {
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 3; // color type: indexed palette
  ihdr[10] = 0; // compression: deflate
  ihdr[11] = 0; // filter: adaptive
  ihdr[12] = 0; // interlace: none

  const compressed = deflateSync(scanlines, { level: 9 });
  const parts = [
    PNG_SIGNATURE,
    makePngChunk("IHDR", ihdr),
    makePngChunk("PLTE", palette),
    makePngChunk("IDAT", compressed),
    makePngChunk("IEND", new Uint8Array(0)),
  ];
  const totalBytes = parts.reduce((sum, part) => sum + part.length, 0);
  const output = new Uint8Array(totalBytes);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

async function generateSplashImages(): Promise<void> {
  const outDir = path.resolve(import.meta.dirname, "..", "public", "splash");
  await mkdir(outDir, { recursive: true });
  let totalBytes = 0;

  for (const size of SIZES) {
    const scanlines = renderIndexedScanlines(size.width, size.height);
    for (const theme of THEMES) {
      const palette = buildPalette(theme);
      const png = encodeIndexedPng(size.width, size.height, palette, scanlines);
      const fileName = `splash-${String(size.width)}x${String(size.height)}-${theme.id}.png`;
      await writeFile(path.join(outDir, fileName), png);
      totalBytes += png.length;
      process.stdout.write(
        `Generated ${fileName} (${String(png.length)} B) — ${size.label} (${String(size.deviceWidth)}x${String(size.deviceHeight)} @${String(size.scale)}x)\n`,
      );
    }
  }
  process.stdout.write(
    `Total: ${String(SIZES.length * THEMES.length)} PNGs, ${String(totalBytes)} bytes (${(totalBytes / 1024).toFixed(1)} KB)\n`,
  );
}

await generateSplashImages();
