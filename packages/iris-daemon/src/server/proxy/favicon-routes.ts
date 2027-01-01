import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Hono } from "hono";
import { z } from "zod";
import { fetchBoundedBytes } from "#src/server/proxy/http-fetch.ts";

const MAX_FAVICON_BYTES = 128 * 1024;
const FETCH_TIMEOUT_MS = 3500;
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MISS_TTL_MS = 60 * 60 * 1000;
const DOMAIN_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/u;
const IPV4_RE = /^\d+(?:\.\d+){3}$/u;
const BLOCKED_SUFFIXES = [
  ".local",
  ".internal",
  ".ts.net",
  ".lan",
  ".home.arpa",
  ".localhost",
] as const;

const recentMisses = new Map<string, number>();

export function sanitizePublicFaviconDomain(raw: string): string | null {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^www\./u, "");
  if (cleaned === "" || cleaned.length > 253) return null;
  if (!DOMAIN_RE.test(cleaned) || IPV4_RE.test(cleaned)) return null;
  if (BLOCKED_SUFFIXES.some((suffix) => cleaned.endsWith(suffix))) return null;
  return cleaned;
}

function fetchFaviconBytes(url: string): Promise<{
  readonly bytes: Uint8Array;
  readonly contentType: string;
} | null> {
  return fetchBoundedBytes(url, {
    timeoutMs: FETCH_TIMEOUT_MS,
    maxBytes: MAX_FAVICON_BYTES,
    headers: { Accept: "image/*,*/*;q=0.5" },
    isAllowedContentType: (baseType) => baseType.startsWith("image/"),
  });
}

function buildGoogleFaviconUrl(domain: string): string {
  const u = new URL("https://t2.gstatic.com/faviconV2");
  u.searchParams.set("client", "SOCIAL");
  u.searchParams.set("type", "FAVICON");
  u.searchParams.set("fallback_opts", "TYPE,SIZE,URL");
  u.searchParams.set("url", `https://${domain}`);
  u.searchParams.set("size", "64");
  return u.toString();
}

async function resolveFavicon(domain: string): Promise<{
  readonly bytes: Uint8Array;
  readonly contentType: string;
} | null> {
  const candidates = [
    buildGoogleFaviconUrl(domain),
    `https://icons.duckduckgo.com/ip3/${encodeURIComponent(domain)}.ico`,
  ];
  for (const url of candidates) {
    const found = await fetchFaviconBytes(url);
    if (found !== null) return found;
  }
  return null;
}

function faviconHeaders(
  contentType: string,
  byteLength: number,
): Record<string, string> {
  return {
    "Content-Type": contentType,
    "Content-Length": String(byteLength),
    "Cache-Control": "private, max-age=604800",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'",
  };
}

const ErrnoSchema = z.object({ code: z.string().optional() });

function isEnoentError(error: unknown): boolean {
  const parsed = ErrnoSchema.safeParse(error);
  return parsed.success && parsed.data.code === "ENOENT";
}

async function readCachedContentType(typePath: string): Promise<string> {
  try {
    const raw = await readFile(typePath, "utf8");
    return raw.trim() || "image/png";
  } catch (error) {
    if (!isEnoentError(error)) {
      console.warn(
        `[iris-favicon] failed to read cached content-type ${typePath}:`,
        error,
      );
    }
    return "image/png";
  }
}

async function readCachedFavicon(
  dataPath: string,
  typePath: string,
): Promise<{
  readonly bytes: Uint8Array;
  readonly contentType: string;
} | null> {
  try {
    const info = await stat(dataPath);
    if (Date.now() - info.mtimeMs >= CACHE_TTL_MS || info.size === 0) {
      return null;
    }
    const [bytes, contentType] = await Promise.all([
      readFile(dataPath),
      readCachedContentType(typePath),
    ]);
    return { bytes: new Uint8Array(bytes), contentType };
  } catch (error) {
    if (!isEnoentError(error)) {
      console.warn(`[iris-favicon] cache read failed for ${dataPath}:`, error);
    }
    return null;
  }
}

async function writeCachedFavicon(
  dataPath: string,
  typePath: string,
  favicon: { readonly bytes: Uint8Array; readonly contentType: string },
): Promise<void> {
  try {
    await mkdir(path.dirname(dataPath), { recursive: true });
    await Promise.all([
      writeFile(dataPath, favicon.bytes),
      writeFile(typePath, favicon.contentType, "utf8"),
    ]);
  } catch (error) {
    console.warn(`[iris-favicon] cache write failed for ${dataPath}:`, error);
  }
}

export function registerFaviconRoutes(app: Hono, irisHome: string): void {
  const cacheDir = path.join(irisHome, "cache", "favicons");

  app.get("/api/favicon", async (c) => {
    const domain = sanitizePublicFaviconDomain(c.req.query("domain") ?? "");
    if (domain === null) {
      return c.body(null, 400);
    }

    const hash = createHash("sha256").update(domain).digest("hex").slice(0, 24);
    const dataPath = path.join(cacheDir, `${hash}.bin`);
    const typePath = path.join(cacheDir, `${hash}.type`);

    const cached = await readCachedFavicon(dataPath, typePath);
    if (cached !== null) {
      return new Response(new Uint8Array(cached.bytes), {
        status: 200,
        headers: faviconHeaders(cached.contentType, cached.bytes.byteLength),
      });
    }

    const missAt = recentMisses.get(domain);
    if (missAt !== undefined && Date.now() - missAt < MISS_TTL_MS) {
      return c.body(null, 404);
    }

    const fetched = await resolveFavicon(domain);
    if (fetched === null) {
      recentMisses.set(domain, Date.now());
      return c.body(null, 404);
    }

    recentMisses.delete(domain);
    await writeCachedFavicon(dataPath, typePath, fetched);

    return new Response(new Uint8Array(fetched.bytes), {
      status: 200,
      headers: faviconHeaders(fetched.contentType, fetched.bytes.byteLength),
    });
  });
}
