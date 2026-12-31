import { mkdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { spawnAndCapture } from "#src/node/spawn-capture.ts";
import {
  buildCacheKey,
  type ThumbnailCommandRunner,
} from "#src/node/thumbnails.ts";

/** Models resize larger images themselves, so more pixels only cost upload. */
const MAX_SIDE_PX = 2048;
const CONVERT_TIMEOUT_MS = 15_000;
const HEIC_EXTS = new Set([".heic", ".heif"]);

export function isHeicPath(filePath: string): boolean {
  return HEIC_EXTS.has(path.extname(filePath).toLowerCase());
}

/**
 * Convert an iPhone photo to a JPEG that models can read, and return its path.
 * The original is never changed. Returns null when it cannot be converted.
 */
export async function convertHeicToJpeg(options: {
  readonly irisHome: string;
  readonly filePath: string;
  readonly runner?: ThumbnailCommandRunner | undefined;
}): Promise<string | null> {
  const { irisHome, filePath, runner = spawnAndCapture } = options;
  const outDir = path.join(irisHome, "cache", "heic");
  const info = await stat(filePath);
  const key = buildCacheKey(filePath, info.mtimeMs, info.size);
  const cachePath = path.join(outDir, `${key}.jpg`);
  if (await Bun.file(cachePath).exists()) return cachePath;

  await mkdir(outDir, { recursive: true });
  const tmpPath = `${cachePath}.${crypto.randomUUID().slice(0, 8)}.tmp.jpg`;
  const resize = ["-Z", String(MAX_SIDE_PX)];
  const format = ["-s", "format", "jpeg", "-s", "formatOptions", "85"];
  try {
    const result = await runner(
      ["sips", ...resize, ...format, filePath, "--out", tmpPath],
      { timeoutMs: CONVERT_TIMEOUT_MS },
    );
    const output = Bun.file(tmpPath);
    if (result.exitCode !== 0 || !(await output.exists()) || output.size === 0)
      return null;
    await rename(tmpPath, cachePath);
    return cachePath;
  } catch (error) {
    console.warn("HEIC conversion failed", error);
    return null;
  } finally {
    await rm(tmpPath, { force: true });
  }
}
