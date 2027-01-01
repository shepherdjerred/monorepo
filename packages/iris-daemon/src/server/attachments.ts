import { realpath, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { IrisDaemonConfig } from "#src/config/paths.ts";
import {
  buildReadDenySubpaths,
  resolvePathAliases,
} from "#src/node/sandbox/seatbelt-profile.ts";

export const MAX_AGENT_ATTACHMENT_BYTES = 100 * 1024 * 1024;
export const MAX_USER_UPLOAD_BYTES = 50 * 1024 * 1024;

const EXT_MEDIA_TYPES: Record<string, string> = {
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".flac": "audio/flac",
  ".aac": "audio/aac",
  ".opus": "audio/opus",
  ".pdf": "application/pdf",
  ".txt": "text/plain; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".tsv": "text/tab-separated-values; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".yaml": "text/yaml; charset=utf-8",
  ".yml": "text/yaml; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".ts": "text/plain; charset=utf-8",
  ".py": "text/plain; charset=utf-8",
  ".zip": "application/zip",
  ".gz": "application/gzip",
  ".tar": "application/x-tar",
};

const SAFE_INLINE_BASE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/bmp",
  "image/x-icon",
  "image/avif",
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "audio/mpeg",
  "audio/wav",
  "audio/ogg",
  "audio/mp4",
  "audio/flac",
  "audio/aac",
  "audio/opus",
  "audio/webm",
  "application/pdf",
  "text/plain",
]);

const ALLOWED_UPLOAD_BASE_TYPES = new Set([
  ...SAFE_INLINE_BASE_TYPES,
  "image/heic",
  "image/heif",
  "text/markdown",
  "text/csv",
  "text/tab-separated-values",
  "text/yaml",
  "application/json",
  "application/zip",
  "application/gzip",
  "application/octet-stream",
]);

export function baseMediaType(mediaType: string): string {
  return mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
}

export function inferMediaTypeFromName(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  return EXT_MEDIA_TYPES[ext] ?? "application/octet-stream";
}

export function uploadMediaType(file: File): string {
  const rawType = baseMediaType(file.type);
  return rawType === "" || rawType === "application/octet-stream"
    ? baseMediaType(inferMediaTypeFromName(file.name))
    : rawType;
}

export function isAllowedUserUploadType(mediaType: string): boolean {
  return ALLOWED_UPLOAD_BASE_TYPES.has(baseMediaType(mediaType));
}

export function isSafeInlineMediaType(mediaType: string): boolean {
  return SAFE_INLINE_BASE_TYPES.has(baseMediaType(mediaType));
}

export async function resolveSafeDiskFilePathForHome(options: {
  readonly config: IrisDaemonConfig;
  readonly baseDir: string;
  readonly rawPath: string;
  readonly maxBytes: number;
  readonly homeDir?: string | undefined;
}): Promise<{
  readonly absPath: string;
  readonly mediaType: string;
  readonly sizeBytes: number;
} | null> {
  const { config, baseDir, rawPath, maxBytes } = options;
  const homeDir = options.homeDir ?? os.homedir();
  const candidate = path.isAbsolute(rawPath)
    ? rawPath
    : path.resolve(baseDir, rawPath);

  let resolved: string;
  try {
    resolved = await realpath(candidate);
  } catch {
    return null;
  }

  const deniedSubpaths = buildReadDenySubpaths(homeDir, config);
  const aliasGroups = await Promise.all(
    deniedSubpaths.map((dir) => resolvePathAliases(dir)),
  );
  const blockedPrefixes = aliasGroups.flat();
  for (const blocked of blockedPrefixes) {
    if (resolved === blocked || resolved.startsWith(`${blocked}${path.sep}`)) {
      return null;
    }
  }

  try {
    const info = await stat(resolved);
    if (!info.isFile() || info.size === 0 || info.size > maxBytes) {
      return null;
    }
    return {
      absPath: resolved,
      mediaType: inferMediaTypeFromName(resolved),
      sizeBytes: info.size,
    };
  } catch {
    return null;
  }
}

export function resolveSafeDiskFilePath(
  config: IrisDaemonConfig,
  baseDir: string,
  rawPath: string,
  maxBytes: number,
): Promise<{
  readonly absPath: string;
  readonly mediaType: string;
  readonly sizeBytes: number;
} | null> {
  return resolveSafeDiskFilePathForHome({
    config,
    baseDir,
    rawPath,
    maxBytes,
  });
}

function sanitizeDispositionName(name: string): string {
  const cleaned = path
    .basename(name)
    .replaceAll(/["\\\r\n]/gu, "_")
    .trim();
  return cleaned === "" ? "attachment" : cleaned;
}

function parseByteRange(
  header: string,
  totalSize: number,
): { readonly start: number; readonly end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/u.exec(header.trim());
  if (match === null) return null;
  const startStr = match[1] ?? "";
  const endStr = match[2] ?? "";
  if (startStr === "" && endStr === "") return null;

  let start: number;
  let end: number;
  if (startStr === "") {
    const suffixLen = Number(endStr);
    if (!Number.isInteger(suffixLen) || suffixLen <= 0) return null;
    start = Math.max(0, totalSize - suffixLen);
    end = totalSize - 1;
  } else {
    start = Number(startStr);
    end =
      endStr === "" ? totalSize - 1 : Math.min(totalSize - 1, Number(endStr));
  }

  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    start >= totalSize ||
    end < start
  ) {
    return null;
  }
  return { start, end };
}

const HTML_PREVIEW_CSP = [
  "sandbox allow-scripts",
  "default-src 'none'",
  "script-src 'unsafe-inline' blob:",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "media-src data: blob:",
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
].join("; ");

export async function serveSandboxedHtmlPreview(
  filePath: string,
  filename: string,
): Promise<Response> {
  const ext = path.extname(filename).toLowerCase();
  if (ext !== ".html" && ext !== ".htm") {
    return Response.json(
      { error: "Preview endpoint only serves HTML attachments" },
      { status: 415 },
    );
  }
  const file = Bun.file(filePath);
  if (!(await file.exists())) {
    return Response.json({ error: "Preview not found" }, { status: 404 });
  }
  const safeName = sanitizeDispositionName(filename);
  return new Response(file, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Disposition": `inline; filename="${safeName}"`,
      "Content-Length": String(file.size),
      "Content-Security-Policy": HTML_PREVIEW_CSP,
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Referrer-Policy": "no-referrer",
      "Permissions-Policy":
        "camera=(), geolocation=(), microphone=(), payment=(), usb=()",
      "Cache-Control": "private, max-age=3600",
    },
  });
}

export async function serveAttachmentWithRange(
  request: Request,
  filePath: string,
  filename: string,
): Promise<Response> {
  const file = Bun.file(filePath);
  if (!(await file.exists())) {
    return Response.json({ error: "Attachment not found" }, { status: 404 });
  }

  const url = new URL(request.url);
  const forceDownload = url.searchParams.get("download") === "1";
  const downloadName = sanitizeDispositionName(
    url.searchParams.get("name") ?? filename,
  );
  const mediaType = inferMediaTypeFromName(filename);
  const disposition =
    forceDownload || !isSafeInlineMediaType(mediaType)
      ? `attachment; filename="${downloadName}"`
      : `inline; filename="${downloadName}"`;

  const baseHeaders: Record<string, string> = {
    "Content-Type": mediaType,
    "Content-Disposition": disposition,
    "Accept-Ranges": "bytes",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'",
    "Cache-Control": "private, max-age=3600",
  };

  const rangeHeader = request.headers.get("range");
  if (rangeHeader !== null && file.size > 0) {
    const parsed = parseByteRange(rangeHeader, file.size);
    if (parsed === null) {
      return new Response(null, {
        status: 416,
        headers: {
          ...baseHeaders,
          "Content-Range": `bytes */${String(file.size)}`,
        },
      });
    }
    const slice = file.slice(parsed.start, parsed.end + 1);
    return new Response(slice, {
      status: 206,
      headers: {
        ...baseHeaders,
        "Content-Range": `bytes ${String(parsed.start)}-${String(parsed.end)}/${String(file.size)}`,
        "Content-Length": String(parsed.end - parsed.start + 1),
      },
    });
  }

  return new Response(file, {
    status: 200,
    headers: {
      ...baseHeaders,
      "Content-Length": String(file.size),
    },
  });
}
