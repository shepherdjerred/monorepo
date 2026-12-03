import { realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Hono } from "hono";
import { z } from "zod";
import {
  BoardMetaSchema,
  type AssetEntry,
  type AssetManifest,
  type AudioAssetEntry,
  type ModelAssetEntry,
} from "#shared/contract.ts";

const RawAssetEntrySchema = z.object({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  path: z.string().min(1),
});

const RawModelEntrySchema = z.object({
  path: z.string().min(1),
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

export function resolveAssetsDir(overrideDir?: string): string | null {
  const raw = overrideDir ?? Bun.env["SCYTHE_ASSETS_DIR"];
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/")) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return path.resolve(trimmed);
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

function mapAssetEntries(
  entries: Readonly<Record<string, z.infer<typeof RawAssetEntrySchema>>>,
): Record<string, AssetEntry> {
  const mapped: Record<string, AssetEntry> = {};
  for (const [key, item] of Object.entries(entries)) {
    const normalized = sanitizeRelPath(item.path);
    if (normalized === null) continue;
    mapped[key] = {
      url: `/api/assets/${normalized}`,
      width: item.width,
      height: item.height,
    };
  }
  return mapped;
}

function mapModels(
  models:
    Readonly<Record<string, z.infer<typeof RawModelEntrySchema>>> | undefined,
): Record<string, ModelAssetEntry> | undefined {
  if (models === undefined) return undefined;
  const mapped: Record<string, ModelAssetEntry> = {};
  for (const [key, item] of Object.entries(models)) {
    const normalized = sanitizeRelPath(item.path);
    if (normalized === null) continue;
    mapped[key] = {
      url: `/api/assets/${normalized}`,
      sizeBytes: item.sizeBytes,
    };
  }
  return mapped;
}

function mapAudio(
  audio:
    Readonly<Record<string, z.infer<typeof RawAudioEntrySchema>>> | undefined,
): Record<string, AudioAssetEntry> | undefined {
  if (audio === undefined) return undefined;
  const mapped: Record<string, AudioAssetEntry> = {};
  for (const [key, item] of Object.entries(audio)) {
    const normalized = sanitizeRelPath(item.path);
    if (normalized === null) continue;
    mapped[key] = {
      url: `/api/assets/${normalized}`,
      kind: item.kind,
    };
  }
  return mapped;
}

export async function loadAssetManifest(
  overrideDir?: string,
): Promise<AssetManifest> {
  const dir = resolveAssetsDir(overrideDir);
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
      const models = mapModels(structured.data.models);
      const audio = mapAudio(structured.data.audio);
      return {
        mode: "steam",
        assets: mapAssetEntries(structured.data.assets),
        ...(models === undefined ? {} : { models }),
        ...(audio === undefined ? {} : { audio }),
        ...(structured.data.boardMeta === undefined
          ? {}
          : { boardMeta: structured.data.boardMeta }),
      };
    }
    return {
      mode: "steam",
      assets: mapAssetEntries(RawAssetRecordSchema.parse(parsed.data)),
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
    const dir = resolveAssetsDir(options?.assetsDir);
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
