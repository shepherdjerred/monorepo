import { createHash } from "node:crypto";
import { mkdir, realpath, rename, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Hono } from "hono";
import { z } from "zod";
import {
  BoardMetaSchema,
  CardTextSchema,
  type AssetEntry,
  type AssetManifest,
  type AudioAssetEntry,
  type ModelAssetEntry,
} from "#shared/contract.ts";

const RawImageSchema = z.object({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  path: z.string().min(1),
  sha256: z.string().optional(),
});
const RawAssetEntrySchema = RawImageSchema.extend({
  standard: RawImageSchema.optional(),
});

const RawModelEntrySchema = z.object({
  path: z.string().min(1),
  sha256: z.string().optional(),
  sizeBytes: z.number().int().nonnegative(),
});

const RawAudioEntrySchema = z.object({
  path: z.string().min(1),
  kind: z.enum(["music", "sfx"]),
});

const RawAssetRecordSchema = z.record(z.string(), RawAssetEntrySchema);

const StructuredManifestSchema = z.object({
  assets: RawAssetRecordSchema,
  models: z.record(z.string(), RawModelEntrySchema).optional(),
  audio: z.record(z.string(), RawAudioEntrySchema).optional(),
  boardMeta: BoardMetaSchema.optional(),
  cardText: CardTextSchema.optional(),
});

const DiskManifestSchema = z.union([
  StructuredManifestSchema,
  RawAssetRecordSchema,
]);

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".webp": "image/webp",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".glb": "model/gltf-binary",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
};

const BundleStampSchema = z.object({
  zipPath: z.string().min(1),
  size: z.number().nonnegative(),
  mtimeMs: z.number(),
});

const inFlightZipExtractions = new Map<string, Promise<string | null>>();

function expandHomePath(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/")) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return path.resolve(trimmed);
}

export function resolveAssetsDir(overrideDir?: string): string | null {
  return expandHomePath(overrideDir ?? Bun.env["SCYTHE_ASSETS_DIR"]);
}

export function getZipCacheDir(zipPath: string): string {
  const hash = createHash("sha256").update(zipPath).digest("hex").slice(0, 12);
  return path.join(os.homedir(), ".cache", "scythe-assets", hash);
}

async function hasMatchingBundleStamp(
  cacheDir: string,
  zipPath: string,
  size: number,
  mtimeMs: number,
): Promise<boolean> {
  const manifestExists = await Bun.file(
    path.join(cacheDir, "manifest.json"),
  ).exists();
  if (!manifestExists) return false;
  const stampFile = Bun.file(path.join(cacheDir, ".bundle-stamp.json"));
  if (!(await stampFile.exists())) return false;
  try {
    const parsed = BundleStampSchema.safeParse(
      JSON.parse(await stampFile.text()),
    );
    return (
      parsed.success &&
      parsed.data.zipPath === zipPath &&
      parsed.data.size === size &&
      parsed.data.mtimeMs === mtimeMs
    );
  } catch {
    return false;
  }
}

async function extractZipBundle(
  zipPath: string,
  size: number,
  mtimeMs: number,
): Promise<string | null> {
  const cacheDir = getZipCacheDir(zipPath);
  if (await hasMatchingBundleStamp(cacheDir, zipPath, size, mtimeMs)) {
    return cacheDir;
  }

  const cacheBase = path.dirname(cacheDir);
  await mkdir(cacheBase, { recursive: true });
  const tmpDir = path.join(
    cacheBase,
    `${path.basename(cacheDir)}.tmp-${String(process.pid)}-${String(Date.now())}`,
  );

  try {
    await mkdir(tmpDir, { recursive: true });
    const proc = Bun.spawn(["unzip", "-oq", zipPath, "-d", tmpDir], {
      stdout: "ignore",
      stderr: "ignore",
    });
    const exitCode = await proc.exited;
    if (
      exitCode !== 0 ||
      !(await Bun.file(path.join(tmpDir, "manifest.json")).exists())
    ) {
      return null;
    }
    await Bun.write(
      path.join(tmpDir, ".bundle-stamp.json"),
      JSON.stringify({ zipPath, size, mtimeMs }),
    );
    await rm(cacheDir, { recursive: true, force: true });
    await rename(tmpDir, cacheDir);
    return cacheDir;
  } catch {
    return null;
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

async function resolveCandidateRoot(candidate: string): Promise<string | null> {
  try {
    const info = await stat(candidate);
    if (info.isDirectory()) {
      return (await Bun.file(path.join(candidate, "manifest.json")).exists())
        ? candidate
        : null;
    }
    if (!info.isFile() || !candidate.toLowerCase().endsWith(".zip")) {
      return null;
    }
    const cacheKey = `${candidate}:${String(info.size)}:${String(info.mtimeMs)}`;
    const existing = inFlightZipExtractions.get(cacheKey);
    if (existing !== undefined) {
      return await existing;
    }
    const pending = (async (): Promise<string | null> => {
      try {
        return await extractZipBundle(candidate, info.size, info.mtimeMs);
      } finally {
        inFlightZipExtractions.delete(cacheKey);
      }
    })();
    inFlightZipExtractions.set(cacheKey, pending);
    return await pending;
  } catch {
    return null;
  }
}

export async function resolveAssetsRoot(
  overrideDir?: string,
): Promise<string | null> {
  if (overrideDir !== undefined) {
    const explicit = expandHomePath(overrideDir);
    if (explicit === null) return null;
    const resolved = await resolveCandidateRoot(explicit);
    return resolved ?? explicit;
  }

  const candidates = [
    expandHomePath(Bun.env["SCYTHE_ASSETS_DIR"]),
    path.join(os.homedir(), "Sync", "Sync", "scythe-assets.zip"),
    path.join(os.homedir(), ".local", "share", "scythe-assets"),
  ];
  for (const candidate of candidates) {
    if (candidate === null) continue;
    const resolved = await resolveCandidateRoot(candidate);
    if (resolved !== null) return resolved;
  }
  return null;
}

function isWithinRoot(root: string, target: string): boolean {
  return target !== root && target.startsWith(root + path.sep);
}

function sanitizeRelPath(rawPath: string): string | null {
  const normalized = rawPath.replace(/^\/+/u, "");
  return normalized.split("/").includes("..") ? null : normalized;
}

export async function resolveAssetFilePath(
  assetsDir: string,
  requestedSubPath: string,
): Promise<
  | { readonly ok: true; readonly filePath: string }
  | { readonly ok: false; readonly status: 403 | 404 }
> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(requestedSubPath);
  } catch {
    return { ok: false, status: 403 };
  }

  if (
    decoded.length === 0 ||
    decoded.includes("\0") ||
    decoded.includes("\\") ||
    decoded.startsWith("/")
  ) {
    return { ok: false, status: 403 };
  }

  const segmentSet = new Set(decoded.split("/"));
  if (segmentSet.has("..") || segmentSet.has(".")) {
    return { ok: false, status: 403 };
  }

  const resolvedRoot = path.resolve(assetsDir);
  const resolvedTarget = path.resolve(resolvedRoot, decoded);
  if (!isWithinRoot(resolvedRoot, resolvedTarget)) {
    return { ok: false, status: 403 };
  }

  if (!(await Bun.file(resolvedTarget).exists())) {
    return { ok: false, status: 404 };
  }

  try {
    const realRoot = await realpath(resolvedRoot);
    const realTarget = await realpath(resolvedTarget);
    return isWithinRoot(realRoot, realTarget)
      ? { ok: true, filePath: realTarget }
      : { ok: false, status: 403 };
  } catch {
    return { ok: false, status: 404 };
  }
}

function assetUrl(
  item: {
    path: string;
    sha256?: string | undefined;
  },
  urlPrefix = "/api/assets/",
): string | null {
  const normalized = sanitizeRelPath(item.path);
  if (normalized === null) return null;
  const version =
    item.sha256 === undefined ? "" : "?v=" + encodeURIComponent(item.sha256);
  return urlPrefix + normalized + version;
}

function mapAssetEntries(
  entries: Readonly<Record<string, z.infer<typeof RawAssetEntrySchema>>>,
  urlPrefix = "/api/assets/",
): Record<string, AssetEntry> {
  const mapped: Record<string, AssetEntry> = {};
  for (const [key, item] of Object.entries(entries)) {
    const url = assetUrl(item, urlPrefix);
    if (url === null) continue;
    const standard = item.standard;
    const standardUrl = standard && assetUrl(standard, urlPrefix);
    mapped[key] = {
      url,
      width: item.width,
      height: item.height,
      ...(standard && standardUrl != null
        ? {
            standard: {
              url: standardUrl,
              width: standard.width,
              height: standard.height,
            },
          }
        : {}),
    };
  }
  return mapped;
}

function mapModels(
  models:
    | Readonly<Record<string, z.infer<typeof RawModelEntrySchema>>>
    | undefined,
  urlPrefix = "/api/assets/",
): Record<string, ModelAssetEntry> | undefined {
  if (models === undefined) return undefined;
  const mapped: Record<string, ModelAssetEntry> = {};
  for (const [key, item] of Object.entries(models)) {
    const url = assetUrl(item, urlPrefix);
    if (url === null) continue;
    mapped[key] = {
      url,
      sizeBytes: item.sizeBytes,
    };
  }
  return mapped;
}

function mapAudio(
  audio:
    | Readonly<Record<string, z.infer<typeof RawAudioEntrySchema>>>
    | undefined,
  urlPrefix = "/api/assets/",
): Record<string, AudioAssetEntry> | undefined {
  if (audio === undefined) return undefined;
  const mapped: Record<string, AudioAssetEntry> = {};
  for (const [key, item] of Object.entries(audio)) {
    const normalized = sanitizeRelPath(item.path);
    if (normalized === null) continue;
    mapped[key] = {
      url: `${urlPrefix}${normalized}`,
      kind: item.kind,
    };
  }
  return mapped;
}

export async function loadAssetManifest(
  overrideDir?: string,
  urlPrefix = "/api/assets/",
): Promise<AssetManifest> {
  const dir = await resolveAssetsRoot(overrideDir);
  if (dir === null) {
    return { mode: "procedural", assets: {} };
  }
  const manifestFile = Bun.file(path.join(dir, "manifest.json"));
  if (!(await manifestFile.exists())) {
    return { mode: "procedural", assets: {} };
  }

  try {
    const rawText = await manifestFile.text();
    const parsedJson: unknown = JSON.parse(rawText);
    const parsed = DiskManifestSchema.safeParse(parsedJson);
    if (!parsed.success) {
      return { mode: "procedural", assets: {} };
    }
    const structured = StructuredManifestSchema.safeParse(parsed.data);
    if (structured.success) {
      const models = mapModels(structured.data.models, urlPrefix);
      const audio = mapAudio(structured.data.audio, urlPrefix);
      return {
        mode: "steam",
        assets: mapAssetEntries(structured.data.assets, urlPrefix),
        ...(structured.data.cardText
          ? { cardText: structured.data.cardText }
          : {}),
        ...(models === undefined ? {} : { models }),
        ...(audio === undefined ? {} : { audio }),
        ...(structured.data.boardMeta === undefined
          ? {}
          : { boardMeta: structured.data.boardMeta }),
      };
    }
    return {
      mode: "steam",
      assets: mapAssetEntries(
        RawAssetRecordSchema.parse(parsed.data),
        urlPrefix,
      ),
    };
  } catch {
    return { mode: "procedural", assets: {} };
  }
}

function extractRawSubPath(rawUrl: string): string | null {
  const pathname = new URL(rawUrl, "http://localhost").pathname;
  const prefix = "/api/assets/";
  return pathname.startsWith(prefix) ? pathname.slice(prefix.length) : null;
}

function parseByteRange(
  rangeHeader: string,
  totalLength: number,
): { readonly start: number; readonly end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/u.exec(rangeHeader.trim());
  if (match === null || totalLength === 0) return null;
  const rawStart = match[1] ?? "";
  const rawEnd = match[2] ?? "";
  if (rawStart === "" && rawEnd === "") return null;
  if (rawStart === "") {
    const suffixLen = Number(rawEnd);
    const start = Math.max(0, totalLength - suffixLen);
    return { start, end: totalLength - 1 };
  }
  const start = Number(rawStart);
  const end =
    rawEnd === "" ? totalLength - 1 : Math.min(Number(rawEnd), totalLength - 1);
  return start <= end && start < totalLength ? { start, end } : null;
}

export function registerAssetRoutes(
  app: Hono,
  options?: { readonly assetsDir?: string | undefined },
): void {
  app.get("/api/assets/manifest", async (c) => {
    const manifest = await loadAssetManifest(options?.assetsDir);
    return c.json(manifest, 200);
  });

  app.get("/api/assets/*", async (c) => {
    const dir = await resolveAssetsRoot(options?.assetsDir);
    if (dir === null) {
      return c.json({ error: "Assets not configured" }, 404);
    }

    const subPath = extractRawSubPath(c.req.url);
    if (subPath === null) {
      return c.json({ error: "Forbidden" }, 403);
    }

    const resolved = await resolveAssetFilePath(dir, subPath);
    if (!resolved.ok) {
      return c.json(
        { error: resolved.status === 403 ? "Forbidden" : "Not found" },
        resolved.status,
      );
    }

    const bytes = await Bun.file(resolved.filePath).bytes();
    const ext = path.extname(resolved.filePath).toLowerCase();
    const contentType = CONTENT_TYPES[ext] ?? "application/octet-stream";
    const rangeHeader = c.req.header("range");

    if (rangeHeader !== undefined) {
      const byteRange = parseByteRange(rangeHeader, bytes.byteLength);
      if (byteRange === null) {
        return new Response(null, {
          status: 416,
          headers: { "Content-Range": `bytes */${String(bytes.byteLength)}` },
        });
      }
      const slice = bytes.slice(byteRange.start, byteRange.end + 1);
      return new Response(slice, {
        status: 206,
        headers: {
          "Content-Type": contentType,
          "Accept-Ranges": "bytes",
          "Content-Length": String(slice.byteLength),
          "Content-Range": `bytes ${String(byteRange.start)}-${String(byteRange.end)}/${String(bytes.byteLength)}`,
          "Cache-Control": "public, max-age=86400",
        },
      });
    }

    return c.body(bytes, 200, {
      "Content-Type": contentType,
      "Accept-Ranges": "bytes",
      "Cache-Control": "public, max-age=86400",
    });
  });
}
