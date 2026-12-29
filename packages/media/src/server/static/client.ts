import type { Env, Hono } from "hono";
import { serveStatic } from "@hono/bun";
import { etag } from "hono/etag";

/**
 * Vite names every file under `assets/` after its content hash, so a URL never
 * changes meaning and a browser may keep its copy for a year without asking.
 */
export const HASHED_ASSET_CACHE_CONTROL = "public, max-age=31536000, immutable";

/**
 * The web app manifest and the icons it names keep one address for good: an
 * installed app, a home-screen icon and a bookmark all hold it, and Vite
 * rewrites no URL inside a manifest. A browser may keep a copy but asks before
 * each use, and the entity tag turns an unchanged file into an empty `304`.
 */
export const WEB_APP_FILE_CACHE_CONTROL = "no-cache";

/** Where Vite copies `public/`: the manifest, and the directory of icons. */
const WEB_APP_FILES = ["/manifest.webmanifest", "/icons/*"] as const;

function isWebAppFile(path: string): boolean {
  return path === "/manifest.webmanifest" || path.startsWith("/icons/");
}

function isShellPath(path: string): boolean {
  return (
    path !== "/api" &&
    !path.startsWith("/api/") &&
    path !== "/metrics" &&
    !path.startsWith("/metrics/") &&
    !path.startsWith("/assets/") &&
    !isWebAppFile(path)
  );
}

/**
 * Serves the built browser client from `root`. Register it after every other
 * GET route: the final handler answers any path outside `/api`, `/assets` and
 * the web app's files with the application shell.
 *
 * Only a file that exists is cacheable: a hashed asset for good; the manifest,
 * icons, and application shell (`index.html`) with `no-cache` and an entity
 * tag so the browser revalidates before use and gets an empty `304` while the
 * release is unchanged. Missing files and non-opted-in API responses keep the
 * `no-store` the application sets on all responses.
 *
 * None of this sits behind the session: a browser fetches a manifest without
 * cookies, and the sign-in page needs its icons.
 */
export function mountMediaClient<E extends Env>(
  app: Hono<E>,
  root: string,
): void {
  app.get(
    "/assets/*",
    serveStatic({
      root,
      onFound: (_path, c) => {
        c.header("Cache-Control", HASHED_ASSET_CACHE_CONTROL);
      },
    }),
  );
  for (const files of WEB_APP_FILES) {
    app.get(
      files,
      etag(),
      serveStatic({
        root,
        onFound: (_path, c) => {
          c.header("Cache-Control", WEB_APP_FILE_CACHE_CONTROL);
        },
      }),
    );
  }
  const shellEtag = etag();
  const serveShell = serveStatic({
    root,
    path: "index.html",
    onFound: (_path, c) => {
      c.header("Cache-Control", WEB_APP_FILE_CACHE_CONTROL);
    },
  });
  app.get(
    "*",
    (c, next) => (isShellPath(c.req.path) ? shellEtag(c, next) : next()),
    (c, next) => (isShellPath(c.req.path) ? serveShell(c, next) : next()),
  );
}
