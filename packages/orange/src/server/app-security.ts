import path from "node:path";
import type { Context } from "hono";
import type { Bootstrap } from "@shepherdjerred/orange/config.ts";

const DEV_LOCAL_ORIGIN_PATTERN =
  /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/u;

export function isAllowedOrigin(
  origin: string | undefined,
  publicOrigin: string,
  environment: Bootstrap["ENVIRONMENT"],
): boolean {
  if (origin === undefined || origin.length === 0) return false;
  if (origin === publicOrigin) return true;
  if (environment === "development" || environment === "test") {
    return DEV_LOCAL_ORIGIN_PATTERN.test(origin);
  }
  return false;
}

export function classifyPublicRoute(pathname: string): string {
  if (pathname === "/healthz") return "healthz";
  if (pathname === "/readyz") return "readyz";
  if (pathname === "/trpc" || pathname.startsWith("/trpc/")) return "trpc";
  if (pathname.startsWith("/assets/")) return "assets";
  if (pathname === "/manifest.webmanifest" || pathname.startsWith("/icons/")) {
    return "static";
  }
  return "spa";
}

export function extractClientIp(c: Context): string {
  const cfIp = c.req.header("cf-connecting-ip")?.trim();
  if (cfIp !== undefined && cfIp.length > 0) return cfIp;
  const forwarded = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
  if (forwarded !== undefined && forwarded.length > 0) return forwarded;
  return "127.0.0.1";
}

export function computeInlineScriptHashes(html: string): string[] {
  const hashes: string[] = [];
  const pattern = /<script(?![^>]*[\s/]src=)[^>]*>([\s\S]*?)<\/script>/giu;
  for (const match of html.matchAll(pattern)) {
    const body = match[1];
    if (body !== undefined && body.length > 0) {
      const digest = new Bun.CryptoHasher("sha256")
        .update(body)
        .digest("base64");
      hashes.push(`'sha256-${digest}'`);
    }
  }
  return hashes;
}

export function buildContentSecurityPolicy(
  scriptHashes: readonly string[],
  environment: Bootstrap["ENVIRONMENT"],
): string {
  const scriptSrc = ["'self'", "https://t.sjer.red", ...scriptHashes];
  if (environment === "development") {
    scriptSrc.push("'unsafe-inline'");
  }
  return [
    "default-src 'self'",
    `script-src ${scriptSrc.join(" ")}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https:",
    "font-src 'self'",
    "connect-src 'self' https://t.sjer.red https://logging.sjer.red",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
}

export function ensureSecurityHeaders(
  headers: Headers,
  environment: Bootstrap["ENVIRONMENT"],
  scriptHashes: readonly string[] = [],
): void {
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "origin");
  if (!headers.has("Content-Security-Policy") || scriptHashes.length > 0) {
    headers.set(
      "Content-Security-Policy",
      buildContentSecurityPolicy(scriptHashes, environment),
    );
  }
}

export function resolveSafeStaticPath(
  resolvedDistDir: string,
  requestPath: string,
): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(requestPath);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  const trimmed = decoded.replace(/^\/+/u, "");
  if (trimmed.length === 0) return null;
  const candidate = path.resolve(resolvedDistDir, trimmed);
  const boundary = resolvedDistDir.endsWith(path.sep)
    ? resolvedDistDir
    : `${resolvedDistDir}${path.sep}`;
  if (!candidate.startsWith(boundary)) return null;
  return candidate;
}

export function contentTypeForPath(filePath: string, fallback: string): string {
  if (filePath.endsWith(".webmanifest")) return "application/manifest+json";
  if (filePath.endsWith(".svg")) return "image/svg+xml";
  if (filePath.endsWith(".woff2")) return "font/woff2";
  if (filePath.endsWith(".css")) return "text/css; charset=utf-8";
  if (filePath.endsWith(".js")) return "text/javascript; charset=utf-8";
  return fallback;
}
