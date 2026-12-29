import path from "node:path";
import type { Hono } from "hono";

/** Built client next to this package, which is where the image copies `dist`. */
export function webRootPath(): string {
  const configured = Bun.env["TASKNOTES_CLIENT_ROOT"]?.trim();
  if (configured !== undefined && configured.length > 0) {
    return path.resolve(configured);
  }
  return path.join(import.meta.dir, "../../tasknotes-web/dist");
}

export function webIndexExists(root: string): boolean {
  return Bun.file(path.join(root, "index.html")).size > 0;
}

/** Production startup refuses to listen without the built client. */
export function requireWebRoot(root: string): void {
  if (!webIndexExists(root)) {
    throw new Error(
      `TaskNotes web UI is missing at ${path.join(root, "index.html")}`,
    );
  }
}

/**
 * Pages and assets are public. `/api` and `/metrics` stay on the auth path,
 * and any `..` segment stays there too so it cannot be served as a file.
 */
export function isDocumentRequest(
  method: string,
  requestPath: string,
): boolean {
  if (method !== "GET" && method !== "HEAD") return false;
  let decoded: string;
  try {
    decoded = decodeURIComponent(requestPath);
  } catch (error_: unknown) {
    if (!(error_ instanceof Error)) throw error_;
    return false;
  }
  if (
    !decoded.startsWith("/") ||
    decoded.includes("\0") ||
    decoded.includes("..")
  ) {
    return false;
  }
  if (decoded === "/metrics" || decoded.startsWith("/metrics/")) return false;
  if (decoded === "/api" || decoded.startsWith("/api/")) return false;
  return true;
}

function requestRelative(requestPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(requestPath);
  } catch (error_: unknown) {
    if (!(error_ instanceof Error)) throw error_;
    return null;
  }
  const pathOnly = decoded.split("?")[0] ?? decoded;
  if (
    !pathOnly.startsWith("/") ||
    pathOnly.includes("\0") ||
    pathOnly.includes("..")
  ) {
    return null;
  }
  const trimmed = pathOnly.replace(/\/+$/, "");
  return trimmed === "" ? "index.html" : trimmed.slice(1);
}

function insideRoot(root: string, full: string): boolean {
  const rel = path.relative(root, full);
  return (
    rel !== "" &&
    rel !== ".." &&
    !rel.startsWith(`..${path.sep}`) &&
    !rel.startsWith(path.sep)
  );
}

/** A file inside `root`, or `index.html` for a client route. `null` is a 404. */
export function documentTarget(
  root: string,
  requestPath: string,
): string | null {
  const relativePath = requestRelative(requestPath);
  if (relativePath === null) return null;
  const full = path.normalize(path.join(root, relativePath));
  if (!insideRoot(root, full)) return null;
  if (Bun.file(full).size > 0) return full;
  if (relativePath.startsWith("assets/") || relativePath.includes(".")) {
    return null;
  }
  const index = path.join(root, "index.html");
  return webIndexExists(root) ? index : null;
}

export const WEB_UI_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' https:",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const NO_CACHE_FILES = new Set([
  "index.html",
  "facet-sw.js",
  "facet.webmanifest",
]);

function cacheControlForTarget(root: string, target: string): string {
  const rel = path.relative(root, target).split(path.sep).join("/");
  if (rel.startsWith("assets/")) {
    return "public, max-age=31536000, immutable";
  }
  if (NO_CACHE_FILES.has(rel)) {
    return "no-cache";
  }
  return "public, max-age=3600";
}

function fileResponse(
  root: string,
  target: string,
  file: Bun.BunFile,
  method: string,
): Response {
  const contentType = file.type === "" ? "application/octet-stream" : file.type;
  const headers: Record<string, string> = {
    "content-type": contentType,
    "content-security-policy": WEB_UI_CSP,
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
    "cache-control": cacheControlForTarget(root, target),
  };
  if (method === "HEAD") {
    headers["content-length"] = String(file.size);
    return new Response(null, { headers });
  }
  return new Response(file, { headers });
}

export function mountWebUi(app: Hono, root: string): void {
  requireWebRoot(root);
  app.use("*", async (c, next) => {
    if (!isDocumentRequest(c.req.method, c.req.path)) {
      await next();
      return;
    }
    const target = documentTarget(root, c.req.path);
    return target === null
      ? c.text("Not found", 404)
      : fileResponse(root, target, Bun.file(target), c.req.method);
  });
}
