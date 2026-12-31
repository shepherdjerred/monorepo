import { createHash } from "node:crypto";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  spawnAndCapture,
  type CapturedSpawn,
} from "#src/node/spawn-capture.ts";
import { supportsThumbnail } from "#src/store/library-index.ts";

const THUMB_MAX_SIDE_PX = 480;
const SUBPROCESS_TIMEOUT_MS = 5000;
const MAX_FALLBACK_RASTER_BYTES = 4 * 1024 * 1024;

const SIPS_RASTER_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/heic",
  "image/heif",
]);

const SIPS_RASTER_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".heic",
  ".heif",
]);

const DIRECT_FALLBACK_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

export type ThumbnailCommandRunner = (
  cmd: readonly string[],
  options: { readonly timeoutMs?: number },
) => Promise<CapturedSpawn>;

export type AttachmentThumbnailOptions = {
  readonly irisHome: string;
  readonly filePath: string;
  readonly filename: string;
  readonly mediaType: string;
  readonly platform?: NodeJS.Platform | undefined;
  readonly runner?: ThumbnailCommandRunner | undefined;
};

export type AttachmentThumbnailResult =
  | {
      readonly ok: true;
      readonly bytes: Uint8Array<ArrayBuffer>;
      readonly contentType: string;
    }
  | {
      readonly ok: false;
      readonly code: "not_found" | "unsupported" | "failed";
      readonly reason: string;
    };

function normalizeBaseType(mediaType: string): string {
  return mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
}

function isSipsRaster(baseType: string, ext: string): boolean {
  return SIPS_RASTER_TYPES.has(baseType) || SIPS_RASTER_EXTS.has(ext);
}

function isPdfAttachment(baseType: string, ext: string): boolean {
  return baseType === "application/pdf" || ext === ".pdf";
}

export function buildCacheKey(
  absPath: string,
  mtimeMs: number,
  sizeBytes: number,
): string {
  return createHash("sha256")
    .update(`${absPath}:${String(mtimeMs)}:${String(sizeBytes)}`)
    .digest("hex");
}

async function safeRm(target: string, recursive = false): Promise<void> {
  try {
    await rm(target, { recursive, force: true });
  } catch {
    // Best-effort temp cleanup.
  }
}

async function readNonEmptyBytes(
  filePath: string,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const file = Bun.file(filePath);
  if (!(await file.exists()) || file.size === 0) return null;
  const buf = await file.arrayBuffer();
  return new Uint8Array(buf);
}

async function runToolSafe(
  runner: ThumbnailCommandRunner,
  cmd: readonly string[],
): Promise<CapturedSpawn | null> {
  try {
    return await runner(cmd, { timeoutMs: SUBPROCESS_TIMEOUT_MS });
  } catch {
    return null;
  }
}

async function persistToCache(
  sourcePath: string,
  cachePath: string,
): Promise<boolean> {
  const tmpOut = `${cachePath}.${crypto.randomUUID().slice(0, 8)}.tmp.png`;
  try {
    await copyFile(sourcePath, tmpOut);
    await rename(tmpOut, cachePath);
    return true;
  } catch {
    await safeRm(tmpOut);
    return false;
  }
}

async function findGeneratedPng(
  tmpDir: string,
  preferredName: string,
): Promise<string | null> {
  const preferred = path.join(tmpDir, preferredName);
  const preferredFile = Bun.file(preferred);
  if ((await preferredFile.exists()) && preferredFile.size > 0) {
    return preferred;
  }
  const entries = await readdir(tmpDir).catch(() => []);
  for (const entry of entries) {
    if (!entry.toLowerCase().endsWith(".png")) continue;
    const candidate = path.join(tmpDir, entry);
    const file = Bun.file(candidate);
    if ((await file.exists()) && file.size > 0) return candidate;
  }
  return null;
}

async function generateWithSips(
  absPath: string,
  cachePath: string,
  runner: ThumbnailCommandRunner,
): Promise<boolean> {
  const tmpOut = `${cachePath}.${crypto.randomUUID().slice(0, 8)}.tmp.png`;
  try {
    const res = await runToolSafe(runner, [
      "sips",
      "-Z",
      String(THUMB_MAX_SIDE_PX),
      "-s",
      "format",
      "png",
      absPath,
      "--out",
      tmpOut,
    ]);
    if (res?.exitCode !== 0) return false;
    const outFile = Bun.file(tmpOut);
    if (!(await outFile.exists()) || outFile.size === 0) return false;
    await rename(tmpOut, cachePath);
    return true;
  } finally {
    await safeRm(tmpOut);
  }
}

async function generateWithQuickLook(
  absPath: string,
  cachePath: string,
  isPdf: boolean,
  runner: ThumbnailCommandRunner,
): Promise<boolean> {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "iris-thumb-"));
  try {
    const qlRes = await runToolSafe(runner, [
      "qlmanage",
      "-t",
      "-s",
      String(THUMB_MAX_SIDE_PX),
      "-o",
      tmpDir,
      absPath,
    ]);
    if (qlRes?.exitCode === 0) {
      const produced = await findGeneratedPng(
        tmpDir,
        `${path.basename(absPath)}.png`,
      );
      if (produced !== null) return await persistToCache(produced, cachePath);
    }

    if (!isPdf) return false;
    const pdfPrefix = path.join(tmpDir, "page");
    const pdfRes = await runToolSafe(runner, [
      "pdftoppm",
      "-png",
      "-f",
      "1",
      "-l",
      "1",
      "-scale-to",
      String(THUMB_MAX_SIDE_PX),
      absPath,
      pdfPrefix,
    ]);
    if (pdfRes?.exitCode !== 0) return false;
    const pdfPng = await findGeneratedPng(tmpDir, "page-1.png");
    if (pdfPng === null) return false;
    return await persistToCache(pdfPng, cachePath);
  } finally {
    await safeRm(tmpDir, true);
  }
}

async function tryGenerateDarwinThumbnail(params: {
  readonly absPath: string;
  readonly thumbsDir: string;
  readonly cachePath: string;
  readonly baseType: string;
  readonly ext: string;
  readonly runner: ThumbnailCommandRunner;
}): Promise<Uint8Array<ArrayBuffer> | null> {
  await mkdir(params.thumbsDir, { recursive: true });
  const created = isSipsRaster(params.baseType, params.ext)
    ? await generateWithSips(params.absPath, params.cachePath, params.runner)
    : await generateWithQuickLook(
        params.absPath,
        params.cachePath,
        isPdfAttachment(params.baseType, params.ext),
        params.runner,
      );
  return created ? readNonEmptyBytes(params.cachePath) : null;
}

async function statAttachmentFile(
  absPath: string,
): Promise<{ readonly mtimeMs: number; readonly size: number } | null> {
  try {
    const info = await stat(absPath);
    return info.isFile() ? { mtimeMs: info.mtimeMs, size: info.size } : null;
  } catch {
    return null;
  }
}

export async function getOrCreateAttachmentThumbnail(
  options: AttachmentThumbnailOptions,
): Promise<AttachmentThumbnailResult> {
  const absPath = path.resolve(options.filePath);
  const info = await statAttachmentFile(absPath);
  if (info === null) {
    return { ok: false, code: "not_found", reason: "Attachment not found" };
  }

  const baseType = normalizeBaseType(options.mediaType);
  const ext = path.extname(options.filename).toLowerCase();
  if (!supportsThumbnail(baseType, options.filename)) {
    return {
      ok: false,
      code: "unsupported",
      reason: "Thumbnail generation is not supported for this file type",
    };
  }

  const thumbsDir = path.join(options.irisHome, "cache", "thumbs");
  const cacheKey = buildCacheKey(absPath, info.mtimeMs, info.size);
  const cachePath = path.join(thumbsDir, `${cacheKey}.png`);

  const cached = await readNonEmptyBytes(cachePath);
  if (cached !== null) {
    return { ok: true, bytes: cached, contentType: "image/png" };
  }

  const platform = options.platform ?? process.platform;
  if (platform === "darwin") {
    const fresh = await tryGenerateDarwinThumbnail({
      absPath,
      thumbsDir,
      cachePath,
      baseType,
      ext,
      runner: options.runner ?? spawnAndCapture,
    });
    if (fresh !== null) {
      return { ok: true, bytes: fresh, contentType: "image/png" };
    }
  }

  if (
    DIRECT_FALLBACK_TYPES.has(baseType) &&
    info.size <= MAX_FALLBACK_RASTER_BYTES
  ) {
    const raw = await readNonEmptyBytes(absPath);
    if (raw !== null) return { ok: true, bytes: raw, contentType: baseType };
  }

  return {
    ok: false,
    code: "failed",
    reason: "Could not generate thumbnail for attachment",
  };
}
