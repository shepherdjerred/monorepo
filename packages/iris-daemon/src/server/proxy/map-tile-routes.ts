import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Hono } from "hono";
import { z } from "zod";
import { fetchBoundedBytes } from "#src/server/proxy/http-fetch.ts";

const MAX_TILE_BYTES = 512 * 1024;
const MAX_PROXY_BYTES = 4 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 8000;
const CACHE_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const JSON_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ZOOM = 19;
const INT_RE = /^\d+$/u;
const OPENFREEMAP_ORIGIN = "https://tiles.openfreemap.org";

const ALLOWED_PROXY_PATTERNS: readonly RegExp[] = [
  /^styles\/(?:positron|dark|liberty|fiord|bright)$/u,
  /^planet$/u,
  /^planet\/[\w-]+\/\d{1,2}\/\d{1,6}\/\d{1,6}\.pbf$/u,
  /^fonts\/[\w %,.-]+\/\d+-\d+\.pbf$/u,
  /^sprites\/[\w-]+\/[\w@.-]+\.(?:json|png)$/u,
  /^natural_earth\/ne2sr\/\d{1,2}\/\d{1,5}\/\d{1,5}\.png$/u,
];

export type MapTileTheme = "light" | "dark";

export type ValidatedTileCoord = {
  readonly theme: MapTileTheme;
  readonly z: number;
  readonly x: number;
  readonly y: number;
};

export type TileFetcher = (url: string) => Promise<{
  readonly bytes: Uint8Array;
  readonly contentType: string;
} | null>;

export function validateMapTileParams(
  themeRaw: string,
  zRaw: string,
  xRaw: string,
  yRaw: string,
): ValidatedTileCoord | null {
  if (themeRaw !== "light" && themeRaw !== "dark") return null;
  const cleanY = yRaw.endsWith(".png") ? yRaw.slice(0, -4) : yRaw;
  if (!INT_RE.test(zRaw) || !INT_RE.test(xRaw) || !INT_RE.test(cleanY)) {
    return null;
  }
  const zoom = Number.parseInt(zRaw, 10);
  const x = Number.parseInt(xRaw, 10);
  const y = Number.parseInt(cleanY, 10);
  if (zoom < 0 || zoom > MAX_ZOOM) return null;
  const limit = 2 ** zoom;
  if (x < 0 || x >= limit || y < 0 || y >= limit) return null;
  return { theme: themeRaw, z: zoom, x, y };
}

export function validateMapProxyPath(rawPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return null;
  }
  const trimmed = decoded.replace(/^\/+/u, "");
  if (trimmed === "" || trimmed.includes("..") || trimmed.includes("\\")) {
    return null;
  }
  return ALLOWED_PROXY_PATTERNS.some((re) => re.test(trimmed)) ? trimmed : null;
}

export function buildUpstreamTileUrls(
  coord: ValidatedTileCoord,
): readonly string[] {
  return [
    `https://tile.openstreetmap.org/${String(coord.z)}/${String(coord.x)}/${String(coord.y)}.png`,
  ];
}

export function inferProxyContentType(validatedPath: string): string {
  if (validatedPath.endsWith(".png")) return "image/png";
  if (validatedPath.endsWith(".pbf")) {
    return validatedPath.startsWith("planet/")
      ? "application/vnd.mapbox-vector-tile"
      : "application/x-protobuf";
  }
  return "application/json; charset=utf-8";
}

function isRewritableJsonPath(validatedPath: string): boolean {
  return validatedPath.startsWith("styles/") || validatedPath === "planet";
}

function rewriteOpenFreeMapUrls(text: string, requestOrigin: string): string {
  const base = `${requestOrigin.replace(/\/+$/u, "")}/api/map-proxy/`;
  return text.replaceAll(`${OPENFREEMAP_ORIGIN}/`, base);
}

function resolveRequestOrigin(
  reqUrl: string,
  forwardedProto: string | undefined,
  forwardedHost: string | undefined,
): string {
  const parsed = new URL(reqUrl);
  const rawProto = forwardedProto?.split(",")[0]?.trim() ?? "";
  const rawHost = forwardedHost?.split(",")[0]?.trim() ?? "";
  const proto = rawProto === "" ? parsed.protocol.replace(":", "") : rawProto;
  const host = rawHost === "" ? parsed.host : rawHost;
  return `${proto}://${host}`;
}

const ALLOWED_VECTOR_OR_JSON_TYPES = new Set([
  "application/json",
  "application/vnd.mapbox-vector-tile",
  "application/x-protobuf",
  "application/octet-stream",
]);

function defaultFetchTile(url: string): Promise<{
  readonly bytes: Uint8Array;
  readonly contentType: string;
} | null> {
  return fetchBoundedBytes(url, {
    timeoutMs: FETCH_TIMEOUT_MS,
    maxBytes: url.startsWith(OPENFREEMAP_ORIGIN)
      ? MAX_PROXY_BYTES
      : MAX_TILE_BYTES,
    headers: {
      Accept: "*/*",
      "User-Agent": "Iris/1.0 (OpenFreeMap tile proxy)",
    },
    isAllowedContentType: (baseType) =>
      ALLOWED_VECTOR_OR_JSON_TYPES.has(baseType) ||
      baseType.startsWith("image/"),
  });
}

function tileHeaders(
  contentType: string,
  byteLength: number,
  maxAgeSeconds = 604_800,
): Record<string, string> {
  return {
    "Content-Type": contentType,
    "Content-Length": String(byteLength),
    "Cache-Control": `private, max-age=${String(maxAgeSeconds)}`,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'",
  };
}

function buildProxyCachePath(cacheRoot: string, validatedPath: string): string {
  const safeSegments = validatedPath
    .split("/")
    .map((seg) => seg.replaceAll(/[^\w.@-]/gu, "_"));
  const fileLeaf = isRewritableJsonPath(validatedPath)
    ? `${safeSegments.at(-1) ?? "index"}.json`
    : (safeSegments.at(-1) ?? "blob");
  return path.join(cacheRoot, ...safeSegments.slice(0, -1), fileLeaf);
}

const ErrnoSchema = z.object({ code: z.string().optional() });

function isEnoentError(error: unknown): boolean {
  const parsed = ErrnoSchema.safeParse(error);
  return parsed.success && parsed.data.code === "ENOENT";
}

async function readCachedBytes(
  filePath: string,
  ttlMs: number,
): Promise<Uint8Array | null> {
  try {
    const info = await stat(filePath);
    if (Date.now() - info.mtimeMs < ttlMs && info.size > 0) {
      return new Uint8Array(await readFile(filePath));
    }
    return null;
  } catch (error) {
    if (!isEnoentError(error)) {
      console.warn(
        `[iris-map-tiles] cache read failed for ${filePath}:`,
        error,
      );
    }
    return null;
  }
}

async function writeCachedBytes(
  filePath: string,
  bytes: Uint8Array,
): Promise<void> {
  try {
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, bytes);
  } catch (error) {
    console.warn(`[iris-map-tiles] cache write failed for ${filePath}:`, error);
  }
}

export function registerMapTileRoutes(
  app: Hono,
  irisHome: string,
  fetcher: TileFetcher = defaultFetchTile,
): void {
  const rasterCacheRoot = path.join(irisHome, "cache", "map-tiles");
  const vectorCacheRoot = path.join(irisHome, "cache", "map-proxy");

  app.get("/api/map-proxy/*", async (c) => {
    const rawSuffix = c.req.path.slice("/api/map-proxy/".length);
    const validatedPath = validateMapProxyPath(rawSuffix);
    if (validatedPath === null) {
      return c.body(null, 400);
    }

    const cachePath = buildProxyCachePath(vectorCacheRoot, validatedPath);
    const rewritable = isRewritableJsonPath(validatedPath);
    const ttl = rewritable ? JSON_CACHE_TTL_MS : CACHE_TTL_MS;
    const contentType = inferProxyContentType(validatedPath);

    let rawBytes = await readCachedBytes(cachePath, ttl);

    if (rawBytes === null) {
      const encodedPath = validatedPath
        .split("/")
        .map((seg) => encodeURIComponent(seg))
        .join("/");
      const fetched = await fetcher(`${OPENFREEMAP_ORIGIN}/${encodedPath}`);
      if (fetched === null) {
        return c.body(null, 502);
      }
      rawBytes = fetched.bytes;
      await writeCachedBytes(cachePath, rawBytes);
    }

    if (rewritable) {
      const origin = resolveRequestOrigin(
        c.req.url,
        c.req.header("x-forwarded-proto"),
        c.req.header("x-forwarded-host") ?? c.req.header("host"),
      );
      const rewritten = rewriteOpenFreeMapUrls(
        new TextDecoder().decode(rawBytes),
        origin,
      );
      const outBytes = new TextEncoder().encode(rewritten);
      return new Response(outBytes, {
        status: 200,
        headers: tileHeaders(contentType, outBytes.byteLength, 3600),
      });
    }

    return new Response(new Uint8Array(rawBytes), {
      status: 200,
      headers: tileHeaders(contentType, rawBytes.byteLength),
    });
  });

  app.get("/api/map-tiles/:theme/:z/:x/:y", async (c) => {
    const coord = validateMapTileParams(
      c.req.param("theme"),
      c.req.param("z"),
      c.req.param("x"),
      c.req.param("y"),
    );
    if (coord === null) {
      return c.body(null, 400);
    }

    const tilePath = path.join(
      rasterCacheRoot,
      "osm",
      String(coord.z),
      String(coord.x),
      `${String(coord.y)}.png`,
    );

    const cached = await readCachedBytes(tilePath, CACHE_TTL_MS);
    if (cached !== null) {
      return new Response(new Uint8Array(cached), {
        status: 200,
        headers: tileHeaders("image/png", cached.byteLength),
      });
    }

    let fetched: {
      readonly bytes: Uint8Array;
      readonly contentType: string;
    } | null = null;
    for (const url of buildUpstreamTileUrls(coord)) {
      fetched = await fetcher(url);
      if (fetched !== null) break;
    }

    if (fetched === null) {
      return c.body(null, 502);
    }

    await writeCachedBytes(tilePath, fetched.bytes);

    return new Response(new Uint8Array(fetched.bytes), {
      status: 200,
      headers: tileHeaders(fetched.contentType, fetched.bytes.byteLength),
    });
  });
}
