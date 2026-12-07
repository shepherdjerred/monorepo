import { stat } from "node:fs/promises";
import { z } from "zod";
import { runCommand as defaultRunCommand } from "#activities/data-dragon/data-dragon-shell.ts";
import { captureBinaryCommand } from "#activities/command-runner.ts";
import { parsePngPixels, type ParsedPng } from "./scout-png-decode.ts";

export const DEFAULT_TARGET_ASSET_KINDS = [
  "discord-screenshot",
  "competition-graph",
  "report-graph",
] as const;

export const DEFAULT_PERCEPTUAL_BLOCK_SIZE = 8;
export const DEFAULT_PERCEPTUAL_MAX_SHIFT_PX = 12;
export const DEFAULT_BLOCK_DIFF_THRESHOLD = 15;
export const DEFAULT_MAX_SHIFTED_MAE = 2;
export const DEFAULT_MAX_SHIFTED_DIFF_RATIO = 0.015;
export const DEFAULT_MAX_SHIFTED_BLOCK_DELTA = 50;

const EARLY_MATCH_DELTA = 0.5;
const COARSE_SHIFT_STEP = 2;

type RunCommand = typeof defaultRunCommand;

export const ShowcaseAssetFileSchema = z.looseObject({
  version: z.number().optional(),
  generatedAt: z.string().optional(),
  assets: z.array(z.record(z.string(), z.unknown())).optional(),
});

export type ComparePngOptions = {
  blockSize?: number | undefined;
  maxShiftPx?: number | undefined;
  blockDiffThreshold?: number | undefined;
  maxShiftedMae?: number | undefined;
  maxShiftedDiffRatio?: number | undefined;
  maxShiftedBlockDelta?: number | undefined;
};

export type PngComparisonResult = {
  identicalDimensions: boolean;
  diffPixels: number;
  totalPixels: number;
  diffRatio: number;
  shiftedMae: number;
  shiftedDiffRatio: number;
  maxShiftedBlockDelta: number;
  hasSignificantVisualChange: boolean;
};

/** 2D summed-area table over premultiplied RGB + alpha for O(1) box means. */
type IntegralImage = {
  width: number;
  height: number;
  stride: number;
  sat: Float64Array;
};

type BoxRgba = readonly [number, number, number, number];
type BoxRect = { x0: number; y0: number; x1: number; y1: number };
type ShiftBounds = {
  dxMin: number;
  dxMax: number;
  dyMin: number;
  dyMax: number;
};
type OneWayShiftMetrics = { mae: number; diffRatio: number; maxDelta: number };

function countVisibleDiffPixels(imgA: ParsedPng, imgB: ParsedPng): number {
  const { bpp, pixels: pixA } = imgA;
  const { pixels: pixB } = imgB;
  let diffPixels = 0;
  for (let i = 0; i < pixA.length; i += bpp) {
    const alphaZero =
      bpp === 4 && (pixA[i + 3] ?? 0) === 0 && (pixB[i + 3] ?? 0) === 0;
    const alphaDiff = bpp === 4 && (pixA[i + 3] ?? 0) !== (pixB[i + 3] ?? 0);
    const rgbDiff =
      pixA[i] !== pixB[i] ||
      pixA[i + 1] !== pixB[i + 1] ||
      pixA[i + 2] !== pixB[i + 2];
    if (!alphaZero && (alphaDiff || rgbDiff)) diffPixels++;
  }
  return diffPixels;
}

function resolveDimensionParam(
  width: number,
  height: number,
  defaults: { cap: number; min: number },
  configured?: number,
): number {
  if (configured !== undefined) {
    return Math.max(defaults.min, Math.floor(configured));
  }
  return Math.min(
    defaults.cap,
    Math.max(defaults.min, Math.floor(Math.min(width, height) / 16)),
  );
}

function buildIntegralImage(img: ParsedPng): IntegralImage {
  const { width, height, bpp, pixels } = img;
  const stride = width + 1;
  const sat = new Float64Array(stride * (height + 1) * 4);
  for (let y = 0; y < height; y++) {
    let rowR = 0,
      rowG = 0,
      rowB = 0,
      rowA = 0;
    const dstRow = (y + 1) * stride,
      prevRow = y * stride,
      srcRow = y * width;
    for (let x = 0; x < width; x++) {
      const idx = (srcRow + x) * bpp;
      const alpha = bpp === 4 ? (pixels[idx + 3] ?? 255) : 255;
      const weight = alpha / 255;
      rowR += (pixels[idx] ?? 0) * weight;
      rowG += (pixels[idx + 1] ?? 0) * weight;
      rowB += (pixels[idx + 2] ?? 0) * weight;
      rowA += alpha;
      const out = (dstRow + x + 1) * 4,
        prev = (prevRow + x + 1) * 4;
      sat[out] = (sat[prev] ?? 0) + rowR;
      sat[out + 1] = (sat[prev + 1] ?? 0) + rowG;
      sat[out + 2] = (sat[prev + 2] ?? 0) + rowB;
      sat[out + 3] = (sat[prev + 3] ?? 0) + rowA;
    }
  }
  return { width, height, stride, sat };
}

function boxMean(ii: IntegralImage, rect: BoxRect): BoxRgba {
  const { stride, sat } = ii;
  const area = (rect.x1 - rect.x0) * (rect.y1 - rect.y0);
  const a = (rect.y0 * stride + rect.x0) * 4;
  const b = (rect.y0 * stride + rect.x1) * 4;
  const c = (rect.y1 * stride + rect.x0) * 4;
  const d = (rect.y1 * stride + rect.x1) * 4;
  const ch = (offset: number): number =>
    ((sat[d + offset] ?? 0) -
      (sat[b + offset] ?? 0) -
      (sat[c + offset] ?? 0) +
      (sat[a + offset] ?? 0)) /
    area;
  return [ch(0), ch(1), ch(2), ch(3)];
}

function rgbaDelta(src: BoxRgba, dst: BoxRgba): number {
  const rgbDelta =
    (Math.abs(src[0] - dst[0]) +
      Math.abs(src[1] - dst[1]) +
      Math.abs(src[2] - dst[2])) /
    3;
  return Math.max(rgbDelta, Math.abs(src[3] - dst[3]));
}

type BoxShiftSearch = {
  dst: IntegralImage;
  srcMean: BoxRgba;
  x0: number;
  y0: number;
  bw: number;
  bh: number;
  maxShiftPx: number;
};

function searchShiftWindow(
  search: BoxShiftSearch,
  bounds: ShiftBounds,
  step: number,
  initialBest: { delta: number; dx: number; dy: number },
): { delta: number; dx: number; dy: number } {
  let best = initialBest;
  for (let dy = bounds.dyMin; dy <= bounds.dyMax; dy += step) {
    const ny0 = search.y0 + dy;
    const ny1 = ny0 + search.bh;
    for (let dx = bounds.dxMin; dx <= bounds.dxMax; dx += step) {
      const nx0 = search.x0 + dx;
      const delta = rgbaDelta(
        search.srcMean,
        boxMean(search.dst, { x0: nx0, y0: ny0, x1: nx0 + search.bw, y1: ny1 }),
      );
      if (delta < best.delta) {
        best = { delta, dx, dy };
        if (best.delta <= EARLY_MATCH_DELTA) return best;
      }
    }
  }
  return best;
}

function bestShiftedDelta(search: BoxShiftSearch): number {
  const { dst, srcMean, x0, y0, bw, bh, maxShiftPx } = search;
  const zero = rgbaDelta(
    srcMean,
    boxMean(dst, { x0, y0, x1: x0 + bw, y1: y0 + bh }),
  );
  if (zero <= EARLY_MATCH_DELTA || maxShiftPx === 0) return zero;

  const fullBounds: ShiftBounds = {
    dxMin: Math.max(-maxShiftPx, -x0),
    dxMax: Math.min(maxShiftPx, dst.width - bw - x0),
    dyMin: Math.max(-maxShiftPx, -y0),
    dyMax: Math.min(maxShiftPx, dst.height - bh - y0),
  };
  const coarse = searchShiftWindow(search, fullBounds, COARSE_SHIFT_STEP, {
    delta: zero,
    dx: 0,
    dy: 0,
  });
  if (coarse.delta <= EARLY_MATCH_DELTA) return coarse.delta;

  // Local 1px refinement around the coarse winner removes odd-pixel aliasing.
  const refineBounds: ShiftBounds = {
    dxMin: Math.max(fullBounds.dxMin, coarse.dx - 1),
    dxMax: Math.min(fullBounds.dxMax, coarse.dx + 1),
    dyMin: Math.max(fullBounds.dyMin, coarse.dy - 1),
    dyMax: Math.min(fullBounds.dyMax, coarse.dy + 1),
  };
  return searchShiftWindow(search, refineBounds, 1, coarse).delta;
}

function computeOneWayShiftMetrics(
  src: IntegralImage,
  dst: IntegralImage,
  params: { blockSize: number; maxShiftPx: number; blockDiffThreshold: number },
): OneWayShiftMetrics {
  let sum = 0,
    diffBlocks = 0,
    maxDelta = 0,
    total = 0;
  for (let y0 = 0; y0 < src.height; y0 += params.blockSize) {
    const y1 = Math.min(src.height, y0 + params.blockSize);
    for (let x0 = 0; x0 < src.width; x0 += params.blockSize) {
      const x1 = Math.min(src.width, x0 + params.blockSize);
      const best = bestShiftedDelta({
        dst,
        srcMean: boxMean(src, { x0, y0, x1, y1 }),
        x0,
        y0,
        bw: x1 - x0,
        bh: y1 - y0,
        maxShiftPx: params.maxShiftPx,
      });
      total++;
      sum += best;
      if (best > params.blockDiffThreshold) diffBlocks++;
      if (best > maxDelta) maxDelta = best;
    }
  }
  return total === 0
    ? { mae: 0, diffRatio: 0, maxDelta: 0 }
    : { mae: sum / total, diffRatio: diffBlocks / total, maxDelta };
}

/**
 * Compare two PNG images with symmetric, shift-tolerant perceptual box
 * matching (using summed-area tables to avoid grid-phase aliasing) so minor
 * subpixel anti-aliasing, font-hinting, and small layout nudges from
 * Satori/ECharts upgrades do not look like real visual changes, while genuine
 * color, theme, badge, bar, curve, or content changes still trigger a refresh.
 */
export function comparePngImages(
  bytesA: Uint8Array,
  bytesB: Uint8Array,
  options?: ComparePngOptions,
): PngComparisonResult {
  const imgA = parsePngPixels(bytesA);
  const imgB = parsePngPixels(bytesB);
  const totalPixels = imgA.width * imgA.height;

  if (
    imgA.width !== imgB.width ||
    imgA.height !== imgB.height ||
    imgA.colorType !== imgB.colorType
  ) {
    return {
      identicalDimensions: false,
      diffPixels: totalPixels,
      totalPixels,
      diffRatio: 1,
      shiftedMae: 255,
      shiftedDiffRatio: 1,
      maxShiftedBlockDelta: 255,
      hasSignificantVisualChange: true,
    };
  }

  const diffPixels = countVisibleDiffPixels(imgA, imgB);
  const diffRatio = totalPixels > 0 ? diffPixels / totalPixels : 0;
  if (diffPixels === 0) {
    return {
      identicalDimensions: true,
      diffPixels: 0,
      totalPixels,
      diffRatio: 0,
      shiftedMae: 0,
      shiftedDiffRatio: 0,
      maxShiftedBlockDelta: 0,
      hasSignificantVisualChange: false,
    };
  }

  const shiftParams = {
    blockSize: resolveDimensionParam(
      imgA.width,
      imgA.height,
      { cap: DEFAULT_PERCEPTUAL_BLOCK_SIZE, min: 1 },
      options?.blockSize,
    ),
    maxShiftPx: resolveDimensionParam(
      imgA.width,
      imgA.height,
      { cap: DEFAULT_PERCEPTUAL_MAX_SHIFT_PX, min: 0 },
      options?.maxShiftPx,
    ),
    blockDiffThreshold:
      options?.blockDiffThreshold ?? DEFAULT_BLOCK_DIFF_THRESHOLD,
  };
  const iiA = buildIntegralImage(imgA);
  const iiB = buildIntegralImage(imgB);
  const ab = computeOneWayShiftMetrics(iiA, iiB, shiftParams);
  const ba = computeOneWayShiftMetrics(iiB, iiA, shiftParams);
  const shiftedMae = Math.max(ab.mae, ba.mae);
  const shiftedDiffRatio = Math.max(ab.diffRatio, ba.diffRatio);
  const maxShiftedBlockDelta = Math.max(ab.maxDelta, ba.maxDelta);

  const hasSignificantVisualChange =
    shiftedMae > (options?.maxShiftedMae ?? DEFAULT_MAX_SHIFTED_MAE) ||
    shiftedDiffRatio >
      (options?.maxShiftedDiffRatio ?? DEFAULT_MAX_SHIFTED_DIFF_RATIO) ||
    maxShiftedBlockDelta >
      (options?.maxShiftedBlockDelta ?? DEFAULT_MAX_SHIFTED_BLOCK_DELTA);

  return {
    identicalDimensions: true,
    diffPixels,
    totalPixels,
    diffRatio,
    shiftedMae,
    shiftedDiffRatio,
    maxShiftedBlockDelta,
    hasSignificantVisualChange,
  };
}

async function defaultReadBaselineBytes(
  cwd: string,
  gitPath: string,
): Promise<Uint8Array> {
  const res = await captureBinaryCommand(["git", "show", gitPath], { cwd });
  if (res.exitCode !== 0)
    throw new Error(`Git show failed ${gitPath}: ${res.stderr}`);
  return res.stdout;
}

const ShowcaseRecordSchema = z.record(z.string(), z.unknown());
const ShowcaseAssetsArraySchema = z.array(ShowcaseRecordSchema);

async function readEligibleAssetFileNames(
  assetIndexPath: string,
  targetKinds: readonly string[],
): Promise<Set<string>> {
  const indexFile = Bun.file(assetIndexPath);
  if (!(await indexFile.exists())) return new Set();
  const raw: unknown = JSON.parse(await indexFile.text());
  const parsed = ShowcaseAssetFileSchema.parse(raw);
  const names = (parsed.assets ?? []).flatMap((a) => {
    const fn = a["fileName"],
      k = a["kind"];
    return typeof fn === "string" &&
      typeof k === "string" &&
      targetKinds.includes(k)
      ? [fn]
      : [];
  });
  return new Set(names);
}

async function updateAssetIndexLengths(
  assetIndexPath: string,
  repoDir: string,
  revertedPaths: readonly string[],
): Promise<void> {
  const indexFile = Bun.file(assetIndexPath);
  if (!(await indexFile.exists())) return;
  const raw: unknown = JSON.parse(await indexFile.text());
  ShowcaseAssetFileSchema.parse(raw);
  const root = ShowcaseRecordSchema.parse(raw);
  const assets = ShowcaseAssetsArraySchema.parse(root["assets"]);
  let updated = false;
  for (const asset of assets) {
    const fn = asset["fileName"];
    const match =
      typeof fn === "string"
        ? revertedPaths.find((p) => p.endsWith(`/${fn}`))
        : undefined;
    if (match === undefined) continue;
    const fileStat = await stat(`${repoDir}/${match}`);
    if (asset["byteLength"] !== fileStat.size) {
      asset["byteLength"] = fileStat.size;
      updated = true;
    }
  }
  if (updated) {
    root["assets"] = assets;
    await Bun.write(assetIndexPath, `${JSON.stringify(root, null, 2)}\n`);
  }
}

export type DiscardShowcaseImageNoiseInput = {
  repoDir: string;
  changedFiles: readonly string[];
  assetIndexPath?: string | undefined;
  component?: string | undefined;
  comparisonOptions?: ComparePngOptions | undefined;
  targetAssetKinds?: readonly string[] | undefined;
  runCommand?: RunCommand | undefined;
  readBaselineBytes?:
    | ((repoDir: string, gitPath: string) => Promise<Uint8Array>)
    | undefined;
};

type RestoreOptions = ComparePngOptions & {
  readBaseline: (d: string, p: string) => Promise<Uint8Array>;
};

async function evaluateImageDrift(
  path: string,
  repoDir: string,
  opts: RestoreOptions,
  runCommand: RunCommand,
): Promise<PngComparisonResult | undefined> {
  const fullPath = `${repoDir}/${path}`;
  if (!(await Bun.file(fullPath).exists())) return undefined;
  const tracked = await runCommand(["git", "ls-files", "--", path], {
    cwd: repoDir,
  });
  if (tracked.length === 0) return undefined;
  try {
    const [curr, base] = await Promise.all([
      Bun.file(fullPath).bytes(),
      opts.readBaseline(repoDir, `HEAD:${path}`),
    ]);
    return comparePngImages(curr, base, opts);
  } catch {
    return undefined;
  }
}

export async function discardShowcaseImageNoise(
  input: DiscardShowcaseImageNoiseInput,
): Promise<string[]> {
  const runCommand = input.runCommand ?? defaultRunCommand;
  const readBaseline = input.readBaselineBytes ?? defaultReadBaselineBytes;
  const targetKinds = input.targetAssetKinds ?? DEFAULT_TARGET_ASSET_KINDS;

  const pngPaths = input.changedFiles.filter((path) => path.endsWith(".png"));
  if (pngPaths.length === 0) return [];

  const eligibleFileNames =
    input.assetIndexPath === undefined
      ? undefined
      : await readEligibleAssetFileNames(input.assetIndexPath, targetKinds);
  const eligiblePaths =
    eligibleFileNames === undefined
      ? pngPaths
      : pngPaths.filter((p) => {
          const fn = p.split("/").pop();
          return fn !== undefined && eligibleFileNames.has(fn);
        });
  if (eligiblePaths.length === 0) return [];

  const reverted: string[] = [];
  const opts: RestoreOptions = { ...input.comparisonOptions, readBaseline };
  for (const path of eligiblePaths) {
    const cmp = await evaluateImageDrift(path, input.repoDir, opts, runCommand);
    if (
      cmp !== undefined &&
      cmp.identicalDimensions &&
      !cmp.hasSignificantVisualChange
    ) {
      await runCommand(["git", "restore", "--", path], { cwd: input.repoDir });
      reverted.push(path);
    }
  }

  if (reverted.length > 0 && input.assetIndexPath !== undefined) {
    await updateAssetIndexLengths(
      input.assetIndexPath,
      input.repoDir,
      reverted,
    );
    console.warn(
      JSON.stringify({
        level: "info",
        msg: "Generated refresh discarded showcase image noise",
        component: input.component ?? "temporal-generated-refresh",
        files: reverted,
      }),
    );
  }
  return reverted;
}
