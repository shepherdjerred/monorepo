import path from "node:path";
import { serveStatic } from "@hono/bun";
import type { Context, Hono } from "hono";
import type { ConsoleEnv } from "./context.ts";

export const IMMUTABLE = "public, max-age=31536000, immutable";
export const NO_CACHE = "no-cache";
export const SHORT_CACHE = "public, max-age=3600";

/**
 * Vite fingerprints everything under `assets/`, so those never change;
 * `index.html` names the current fingerprints, so it is revalidated on every
 * load; other root files (favicon, robots.txt) are cached for an hour.
 */
export function cacheControlFor(relativePath: string): string {
  const normalized = relativePath.split(path.sep).join("/");
  if (normalized.startsWith("assets/")) return IMMUTABLE;
  return normalized === "index.html" ? NO_CACHE : SHORT_CACHE;
}

const RELEASE_MARKER = "__CONSOLE_RELEASE__";

/** Opt-in consoles share the serving image's release without rebuilding JS. */
export async function readConsoleIndex(
  root: string,
): Promise<string | undefined> {
  const index = Bun.file(path.join(root, "index.html"));
  if (!(await index.exists())) return undefined;
  const html = await index.text();
  if (!html.includes(RELEASE_MARKER)) return html;
  const release = Bun.env["VERSION"] ?? "dev";
  if (!/^[A-Za-z0-9][\w.+-]*$/u.test(release)) {
    throw new Error("Invalid console image version");
  }
  if (html.indexOf(RELEASE_MARKER) !== html.lastIndexOf(RELEASE_MARKER)) {
    throw new Error("Duplicate console release marker");
  }
  return html.replace(RELEASE_MARKER, release);
}

async function serveIndex(
  c: Context<ConsoleEnv>,
  root: string,
  label: "static" | "spa",
): Promise<Response | undefined> {
  const html = await readConsoleIndex(root);
  if (html === undefined) return undefined;
  c.set("routeLabel", label);
  return c.html(html, 200, { "Cache-Control": NO_CACHE });
}

/**
 * Serves the client build. A missing hashed asset is a 404, never the SPA
 * shell; any other missing file falls through to the app's own routes.
 */
export function mountStaticFiles(app: Hono<ConsoleEnv>, root: string): void {
  const resolvedRoot = path.resolve(root);
  const files = serveStatic<ConsoleEnv>({
    root,
    onFound: (filePath: string, c: Context<ConsoleEnv>) => {
      c.set("routeLabel", "static");
      c.header(
        "Cache-Control",
        cacheControlFor(path.relative(resolvedRoot, path.resolve(filePath))),
      );
    },
  });
  app.use("/assets/*", files);
  app.all("/assets/*", (c) => c.notFound());
  app.get("*", async (c, next) => {
    if (c.req.path === "/" || c.req.path === "/index.html") {
      return (await serveIndex(c, root, "static")) ?? next();
    }
    return files(c, next);
  });
}

/** Any other GET renders `index.html`, so client routes survive a reload. */
export function mountSpaFallback(app: Hono<ConsoleEnv>, root: string): void {
  app.get("*", async (c) => (await serveIndex(c, root, "spa")) ?? c.notFound());
}
