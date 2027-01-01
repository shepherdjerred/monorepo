import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { deflateSync } from "node:zlib";
import sharp from "sharp";
import { afterEach, describe, expect, test } from "vitest";
import {
  comparePngImages,
  compareShowcaseImages,
} from "./scout-image-compare.ts";
import {
  ShowcaseAssetFileSchema,
  discardShowcaseImageNoise,
} from "./scout-image-drift.ts";
import { parsePngPixels } from "#lib/png-decode.ts";
import { runCommand as shellRunCommand } from "#activities/data-dragon/data-dragon-shell.ts";

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(Bun.hash.crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function createTestPng(
  width: number,
  height: number,
  fillOrPixels: { r: number; g: number; b: number; a: number } | Buffer,
): Uint8Array {
  const bpp = 4;
  const pixels = Buffer.isBuffer(fillOrPixels)
    ? fillOrPixels
    : Buffer.alloc(width * height * bpp);

  if (!Buffer.isBuffer(fillOrPixels)) {
    for (let i = 0; i < pixels.length; i += bpp) {
      pixels[i] = fillOrPixels.r;
      pixels[i + 1] = fillOrPixels.g;
      pixels[i + 2] = fillOrPixels.b;
      pixels[i + 3] = fillOrPixels.a;
    }
  }

  const stride = 1 + width * bpp;
  const raw = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0;
    pixels.copy(raw, y * stride + 1, y * width * bpp, (y + 1) * width * bpp);
  }

  const idatData = deflateSync(raw);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", idatData),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function paintRect(
  buffer: Buffer,
  width: number,
  rect: { x: number; y: number; w: number; h: number },
  color: { r: number; g: number; b: number; a?: number },
): void {
  const height = buffer.length / (width * 4);
  const yEnd = Math.min(height, rect.y + rect.h);
  const xEnd = Math.min(width, rect.x + rect.w);
  for (let y = Math.max(0, rect.y); y < yEnd; y++) {
    for (let x = Math.max(0, rect.x); x < xEnd; x++) {
      const idx = (y * width + x) * 4;
      buffer[idx] = color.r;
      buffer[idx + 1] = color.g;
      buffer[idx + 2] = color.b;
      buffer[idx + 3] = color.a ?? 255;
    }
  }
}

/**
 * Create a realistic 256x192 card/chart-like fixture with a dark background,
 * bordered card frame, and horizontal bars so shifting the layout by a few
 * pixels creates a large raw pixel diff (>5%) with near-zero perceptual drift.
 */
function createShowcaseCanvas(
  width = 256,
  height = 192,
  shiftX = 0,
  shiftY = 0,
): { bytes: Uint8Array; buffer: Buffer } {
  const buffer = Buffer.alloc(width * height * 4);
  paintRect(
    buffer,
    width,
    { x: 0, y: 0, w: width, h: height },
    { r: 15, g: 20, b: 30 },
  );
  // Card frame border
  paintRect(
    buffer,
    width,
    { x: 24 + shiftX, y: 24 + shiftY, w: 200, h: 140 },
    { r: 220, g: 180, b: 60 },
  );
  paintRect(
    buffer,
    width,
    { x: 26 + shiftX, y: 26 + shiftY, w: 196, h: 136 },
    { r: 22, g: 28, b: 42 },
  );
  // Three horizontal bars inside the card
  for (const [index, barWidth] of [140, 100, 72].entries()) {
    paintRect(
      buffer,
      width,
      { x: 40 + shiftX, y: 48 + index * 32 + shiftY, w: barWidth, h: 14 },
      { r: 80 + index * 35, g: 160, b: 210 - index * 30 },
    );
  }
  return { bytes: createTestPng(width, height, buffer), buffer };
}

async function assertImageNotReverted(params: {
  repoDir: string;
  pngPath: string;
  assetIndexPath: string;
}): Promise<void> {
  const reverted = await discardShowcaseImageNoise({
    repoDir: params.repoDir,
    changedFiles: [params.pngPath],
    assetIndexPath: params.assetIndexPath,
    component: "test",
  });
  expect(reverted).toEqual([]);
  const status = await shellRunCommand(["git", "status", "--porcelain"], {
    cwd: params.repoDir,
  });
  expect(status).toContain(params.pngPath);
}

describe("parsePngPixels", () => {
  test("throws on invalid PNG signature", () => {
    expect(() => parsePngPixels(new Uint8Array([1, 2, 3, 4]))).toThrow(
      "Invalid PNG: file too short",
    );
    expect(() => parsePngPixels(new Uint8Array(10))).toThrow(
      "Invalid PNG signature",
    );
  });

  test("correctly parses valid RGBA PNG", () => {
    const png = createTestPng(2, 2, { r: 10, g: 20, b: 30, a: 255 });
    const parsed = parsePngPixels(png);
    expect(parsed.width).toBe(2);
    expect(parsed.height).toBe(2);
    expect(parsed.bpp).toBe(4);
    expect(parsed.pixels.length).toBe(16);
    expect(parsed.pixels[0]).toBe(10);
    expect(parsed.pixels[1]).toBe(20);
    expect(parsed.pixels[2]).toBe(30);
    expect(parsed.pixels[3]).toBe(255);
  });
});

describe("comparePngImages", () => {
  test("returns zero diff for identical images", () => {
    const png1 = createTestPng(10, 10, { r: 100, g: 150, b: 200, a: 255 });
    const png2 = createTestPng(10, 10, { r: 100, g: 150, b: 200, a: 255 });
    const res = comparePngImages(png1, png2);
    expect(res.identicalDimensions).toBe(true);
    expect(res.diffPixels).toBe(0);
    expect(res.diffRatio).toBe(0);
    expect(res.hasSignificantVisualChange).toBe(false);
  });

  test("flags different dimensions as a significant visual change", () => {
    const png1 = createTestPng(10, 10, { r: 100, g: 150, b: 200, a: 255 });
    const png2 = createTestPng(10, 12, { r: 100, g: 150, b: 200, a: 255 });
    const res = comparePngImages(png1, png2);
    expect(res.identicalDimensions).toBe(false);
    expect(res.diffRatio).toBe(1);
    expect(res.hasSignificantVisualChange).toBe(true);
  });

  test("ignores RGB differences on fully transparent pixels (alpha === 0)", () => {
    const png1 = createTestPng(10, 10, { r: 255, g: 255, b: 255, a: 0 });
    const png2 = createTestPng(10, 10, { r: 0, g: 0, b: 0, a: 0 });
    const res = comparePngImages(png1, png2);
    expect(res.identicalDimensions).toBe(true);
    expect(res.diffPixels).toBe(0);
    expect(res.hasSignificantVisualChange).toBe(false);
  });

  test("detects opaque black versus fully transparent pixels", () => {
    const png1 = createTestPng(64, 64, { r: 0, g: 0, b: 0, a: 255 });
    const png2 = createTestPng(64, 64, { r: 0, g: 0, b: 0, a: 0 });
    const res = comparePngImages(png1, png2);
    expect(res.hasSignificantVisualChange).toBe(true);
    expect(res.maxShiftedBlockDelta).toBe(255);
  });

  test("treats small full-canvas layout shifts (e.g. Satori/ECharts margin nudges) as noise", () => {
    const base = createShowcaseCanvas(256, 192, 0, 0);
    const shifted = createShowcaseCanvas(256, 192, 2, 3);
    const res = comparePngImages(base.bytes, shifted.bytes);
    expect(res.identicalDimensions).toBe(true);
    expect(res.diffRatio).toBeGreaterThan(0.05);
    expect(res.hasSignificantVisualChange).toBe(false);
  });

  test("flags global theme/background tint changes", () => {
    const base = createShowcaseCanvas(256, 192, 0, 0);
    const tinted = Buffer.from(base.buffer);
    for (let i = 0; i < tinted.length; i += 4) {
      tinted[i] = Math.min(255, (tinted[i] ?? 0) + 20);
      tinted[i + 1] = Math.min(255, (tinted[i + 1] ?? 0) + 15);
      tinted[i + 2] = Math.min(255, (tinted[i + 2] ?? 0) + 25);
    }
    const res = comparePngImages(base.bytes, createTestPng(256, 192, tinted));
    expect(res.hasSignificantVisualChange).toBe(true);
    expect(res.shiftedMae).toBeGreaterThan(10);
  });

  test("flags localized badge or banner recolors", () => {
    const base = createShowcaseCanvas(256, 192, 0, 0);
    const recolored = Buffer.from(base.buffer);
    paintRect(
      recolored,
      256,
      { x: 140, y: 110, w: 32, h: 24 },
      { r: 220, g: 40, b: 40 },
    );
    const res = comparePngImages(
      base.bytes,
      createTestPng(256, 192, recolored),
    );
    expect(res.hasSignificantVisualChange).toBe(true);
    expect(res.maxShiftedBlockDelta).toBeGreaterThan(50);
  });

  test("symmetrically flags removed chart bars in either argument order", () => {
    const base = createShowcaseCanvas(256, 192, 0, 0);
    const shorter = Buffer.from(base.buffer);
    paintRect(
      shorter,
      256,
      { x: 100, y: 48, w: 80, h: 14 },
      { r: 22, g: 28, b: 42 },
    );
    const shorterBytes = createTestPng(256, 192, shorter);

    expect(
      comparePngImages(base.bytes, shorterBytes).hasSignificantVisualChange,
    ).toBe(true);
    expect(
      comparePngImages(shorterBytes, base.bytes).hasSignificantVisualChange,
    ).toBe(true);
  });
});

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function createRepository(
  kind = "discord-screenshot",
  format: "png" | "webp" = "png",
): Promise<{
  repoDir: string;
  pngPath: string;
  assetIndexPath: string;
  baselinePngBytes: Uint8Array;
  baselineBuffer: Buffer;
}> {
  const repoDir = await mkdtemp(`${tmpdir()}/scout-image-drift-test-`);
  temporaryDirectories.push(repoDir);

  const runGit = (args: string[]) => shellRunCommand(args, { cwd: repoDir });
  await runGit(["git", "init", "-q"]);
  await runGit(["git", "config", "user.email", "test@example.com"]);
  await runGit(["git", "config", "user.name", "Test"]);

  const relPngDir = "packages/scout-for-lol/public";
  const relPngFile = `showcase.${format}`;
  const relPngPath = `${relPngDir}/${relPngFile}`;
  const relIndexPath = "packages/scout-for-lol/assets.json";

  const { bytes: rawPngBytes, buffer: baselineBuffer } = createShowcaseCanvas(
    256,
    192,
    0,
    0,
  );
  const baselinePngBytes =
    format === "webp"
      ? await sharp(rawPngBytes).webp({ quality: 85, effort: 6 }).toBuffer()
      : rawPngBytes;
  await Bun.write(`${repoDir}/${relPngPath}`, baselinePngBytes, {
    createPath: true,
  });

  const initialAssetIndex = {
    version: 1,
    generatedAt: "2026-01-01T00:00:00.000Z",
    assets: [
      {
        id: "showcase-1",
        title: "Showcase 1",
        group: "Group 1",
        kind,
        fileName: relPngFile,
        byteLength: baselinePngBytes.length,
      },
    ],
  };

  await Bun.write(
    `${repoDir}/${relIndexPath}`,
    `${JSON.stringify(initialAssetIndex, null, 2)}\n`,
    { createPath: true },
  );

  await runGit(["git", "add", "."]);
  await runGit(["git", "commit", "-qm", "baseline"]);

  return {
    repoDir,
    pngPath: relPngPath,
    assetIndexPath: `${repoDir}/${relIndexPath}`,
    baselinePngBytes,
    baselineBuffer,
  };
}

describe("discardShowcaseImageNoise", () => {
  for (const kind of [
    "discord-screenshot",
    "competition-graph",
    "report-graph",
  ]) {
    test(`reverts ${kind} PNG and restores asset index byteLength on small layout shift`, async () => {
      const { repoDir, pngPath, assetIndexPath, baselinePngBytes } =
        await createRepository(kind);

      const shiftedPngBytes = createShowcaseCanvas(256, 192, 2, 2).bytes;
      await Bun.write(`${repoDir}/${pngPath}`, shiftedPngBytes);

      const root = ShowcaseAssetFileSchema.parse(
        JSON.parse(await Bun.file(assetIndexPath).text()),
      );
      if (root.assets?.[0] !== undefined) {
        root.assets[0]["byteLength"] = shiftedPngBytes.length;
      }
      await Bun.write(assetIndexPath, `${JSON.stringify(root, null, 2)}\n`);

      const reverted = await discardShowcaseImageNoise({
        repoDir,
        changedFiles: [pngPath, "packages/scout-for-lol/assets.json"],
        assetIndexPath,
        component: "test",
      });

      expect(reverted).toEqual([pngPath]);

      const statusAfter = await shellRunCommand(
        ["git", "status", "--porcelain"],
        {
          cwd: repoDir,
        },
      );
      expect(statusAfter).not.toContain(pngPath);

      const restoredRaw: unknown = JSON.parse(
        await Bun.file(assetIndexPath).text(),
      );
      expect(
        typeof restoredRaw === "object" &&
          restoredRaw !== null &&
          Object.keys(restoredRaw),
      ).toEqual(["version", "generatedAt", "assets"]);
      const restoredIndex = ShowcaseAssetFileSchema.parse(restoredRaw);
      expect(restoredIndex.assets?.[0]?.["byteLength"]).toBe(
        baselinePngBytes.length,
      );
      const firstRestoredAsset = restoredIndex.assets?.[0];
      expect(firstRestoredAsset).toBeDefined();
      if (firstRestoredAsset !== undefined) {
        expect(Object.keys(firstRestoredAsset)).toEqual([
          "id",
          "title",
          "group",
          "kind",
          "fileName",
          "byteLength",
        ]);
      }
    });
  }

  test("fails loudly when asset index is invalid JSON during length repair", async () => {
    const { repoDir, pngPath, assetIndexPath } = await createRepository();
    await Bun.write(assetIndexPath, "invalid json");
    await Bun.write(
      `${repoDir}/${pngPath}`,
      createShowcaseCanvas(256, 192, 2, 2).bytes,
    );
    await expect(
      discardShowcaseImageNoise({
        repoDir,
        changedFiles: [pngPath],
        assetIndexPath,
      }),
    ).rejects.toThrow();
  });

  test("leaves PNG alone when a localized visual element changes (e.g. recolored badge or shortened bar)", async () => {
    const { repoDir, pngPath, assetIndexPath, baselineBuffer } =
      await createRepository("competition-graph");
    const copy = Buffer.from(baselineBuffer);
    paintRect(
      copy,
      256,
      { x: 100, y: 48, w: 80, h: 14 },
      { r: 22, g: 28, b: 42 },
    );
    await Bun.write(`${repoDir}/${pngPath}`, createTestPng(256, 192, copy));
    await assertImageNotReverted({ repoDir, pngPath, assetIndexPath });
  });

  test("leaves PNG alone when dimensions change", async () => {
    const { repoDir, pngPath, assetIndexPath } = await createRepository();
    await Bun.write(
      `${repoDir}/${pngPath}`,
      createShowcaseCanvas(256, 200, 0, 0).bytes,
    );
    await assertImageNotReverted({ repoDir, pngPath, assetIndexPath });
  });

  test("skips untracked PNG files", async () => {
    const { repoDir, assetIndexPath } = await createRepository();
    const untrackedPng = "packages/scout-for-lol/public/new.png";
    await Bun.write(
      `${repoDir}/${untrackedPng}`,
      createTestPng(10, 10, { r: 1, g: 1, b: 1, a: 255 }),
      { createPath: true },
    );

    const reverted = await discardShowcaseImageNoise({
      repoDir,
      changedFiles: [untrackedPng],
      assetIndexPath,
      component: "test",
    });

    expect(reverted).toEqual([]);
  });

  test("skips s3-image assets even if drift is visually tiny", async () => {
    const { repoDir, pngPath, assetIndexPath } =
      await createRepository("s3-image");
    await Bun.write(
      `${repoDir}/${pngPath}`,
      createShowcaseCanvas(256, 192, 1, 1).bytes,
    );
    await assertImageNotReverted({ repoDir, pngPath, assetIndexPath });
  });
});

describe("discardShowcaseImageNoise (WebP)", () => {
  test("reverts WebP showcase asset on small layout shift and keeps genuine visual changes", async () => {
    const {
      repoDir,
      pngPath: relWebpPath,
      assetIndexPath,
      baselinePngBytes: baselineWebp,
      baselineBuffer,
    } = await createRepository("discord-screenshot", "webp");

    // Small layout shift in WebP should be treated as noise and reverted.
    const shiftedWebp = await sharp(createShowcaseCanvas(256, 192, 2, 2).bytes)
      .webp({ quality: 85, effort: 6 })
      .toBuffer();
    const shiftComparison = await compareShowcaseImages(
      baselineWebp,
      shiftedWebp,
    );
    expect(shiftComparison.hasSignificantVisualChange).toBe(false);
    await Bun.write(`${repoDir}/${relWebpPath}`, shiftedWebp);
    const shiftedIndex = ShowcaseAssetFileSchema.parse(
      JSON.parse(await Bun.file(assetIndexPath).text()),
    );
    if (shiftedIndex.assets?.[0] !== undefined) {
      shiftedIndex.assets[0]["byteLength"] = shiftedWebp.length;
    }
    await Bun.write(
      assetIndexPath,
      `${JSON.stringify(shiftedIndex, null, 2)}\n`,
    );

    const reverted = await discardShowcaseImageNoise({
      repoDir,
      changedFiles: [relWebpPath, "packages/scout-for-lol/assets.json"],
      assetIndexPath,
      component: "test",
    });
    expect(reverted).toEqual([relWebpPath]);
    const restoredIndex = ShowcaseAssetFileSchema.parse(
      JSON.parse(await Bun.file(assetIndexPath).text()),
    );
    expect(restoredIndex.assets?.[0]?.["byteLength"]).toBe(baselineWebp.length);

    // Genuine visual change in WebP must not be reverted.
    const recolored = Buffer.from(baselineBuffer);
    paintRect(
      recolored,
      256,
      { x: 140, y: 110, w: 32, h: 24 },
      { r: 220, g: 40, b: 40 },
    );
    const recoloredWebp = await sharp(createTestPng(256, 192, recolored))
      .webp({ quality: 85, effort: 6 })
      .toBuffer();
    await Bun.write(`${repoDir}/${relWebpPath}`, recoloredWebp);
    await assertImageNotReverted({
      repoDir,
      pngPath: relWebpPath,
      assetIndexPath,
    });
  });
});
