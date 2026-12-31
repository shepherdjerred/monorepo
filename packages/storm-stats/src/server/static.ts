import path from "node:path";
import type { Hono, MiddlewareHandler } from "hono";
import { secureHeaders } from "hono/secure-headers";
import type { ViewerRole } from "@shepherdjerred/storm-stats/shared/contract.ts";
import { formatDocumentTitle } from "@shepherdjerred/storm-stats/shared/routes.ts";
import {
  CURRENT_SHELL,
  NEXT_SHELL,
  markStandIn,
  resolvePage,
} from "./next/shell.ts";

export function createStormStatsSecurityHeaders(): MiddlewareHandler {
  return secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'", "https://t.sjer.red"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:"],
      fontSrc: ["'self'", "data:"],
      connectSrc: [
        "'self'",
        "https://ts-mc.net",
        "https://t.sjer.red",
        "https://logging.sjer.red",
      ],
      manifestSrc: ["'self'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
      objectSrc: ["'none'"],
    },
    xFrameOptions: "DENY",
  });
}

export const DEFAULT_CLIENT_ROOT = path.resolve(
  import.meta.dir,
  "../../dist/client",
);

function nextShellPath(clientRoot: string): string {
  return path.resolve(clientRoot, NEXT_SHELL);
}

async function resolveSafeClientFile(
  clientRoot: string,
  relativePath: string,
): Promise<ReturnType<typeof Bun.file> | null> {
  const resolvedRoot = path.resolve(clientRoot);
  const stripped = relativePath.replace(/^\/+/u, "");
  if (stripped.length === 0) {
    return null;
  }
  const candidate = path.resolve(resolvedRoot, stripped);
  if (!candidate.startsWith(`${resolvedRoot}${path.sep}`)) {
    return null;
  }
  // The redesigned page is only ever sent by resolvePage, never as a file, so
  // no spelling of its path reaches it while it is off.
  if (candidate.toLowerCase() === nextShellPath(clientRoot).toLowerCase()) {
    return null;
  }
  const file = Bun.file(candidate);
  return (await file.exists()) ? file : null;
}

const TITLE_ELEMENT = /<title>[^<]*<\/title>/u;

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Gives the SPA shell its page title, so the tab names the page before the
 * client script runs; the client keeps that title and only retitles on
 * client-side navigation.
 */
export function withPageTitle(html: string, pageTitle: string): string {
  if (!TITLE_ELEMENT.test(html)) {
    throw new Error("The storm-stats page has no <title> element");
  }
  const title = formatDocumentTitle(pageTitle);
  // A function, because a `$` in a name is special in a replacement string.
  return html.replace(
    TITLE_ELEMENT,
    () => `<title>${escapeHtml(title)}</title>`,
  );
}

/**
 * Mounts SPA static asset and HTML fallback routes on a Hono app.
 *
 * `redesignEnabled` picks the client a page address gets. It is asked for each
 * page load, so a flag change needs no restart.
 *
 * Must be registered AFTER `/api/*` routes and `/api/*` 404 catch-alls so
 * unmatched API endpoints never fall back to `index.html`.
 */
export function attachSpaStaticRoutes(
  app: Hono,
  clientRoot: string,
  viewer: ViewerRole,
  redesignEnabled: () => Promise<boolean>,
): void {
  app.get("/assets/*", async (c) => {
    const file = await resolveSafeClientFile(clientRoot, c.req.path);
    if (file === null) {
      return c.text("not found", 404);
    }
    return new Response(file, {
      status: 200,
      headers: {
        "Content-Type": file.type,
        "Cache-Control": "public, max-age=31536000, immutable",
      },
    });
  });

  app.all("/assets/*", (c) => c.text("not found", 404));

  app.get("*", async (c) => {
    const reqPath = c.req.path;
    if (reqPath !== "/" && path.extname(reqPath).length > 0) {
      const staticFile = await resolveSafeClientFile(clientRoot, reqPath);
      if (staticFile !== null) {
        return new Response(staticFile, {
          status: 200,
          headers: {
            "Content-Type": staticFile.type,
            "Cache-Control": "public, max-age=3600",
          },
        });
      }
      return c.text("not found", 404);
    }

    const { pathname, search } = new URL(c.req.url);
    const page = resolvePage({
      pathname,
      search,
      viewer,
      redesign: await redesignEnabled(),
    });
    if (page.kind === "redirect") {
      // Temporary: the old address works again if the redesign is turned off.
      c.header("Cache-Control", "no-cache");
      return c.redirect(page.location, 302);
    }
    const shell =
      page.file === CURRENT_SHELL
        ? await resolveSafeClientFile(clientRoot, CURRENT_SHELL)
        : Bun.file(nextShellPath(clientRoot));
    if (shell === null || !(await shell.exists())) {
      return c.text("not found", 404);
    }
    const html = withPageTitle(await shell.text(), page.title);
    return new Response(page.standsIn ? markStandIn(html) : html, {
      status: page.found ? 200 : 404,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-cache",
      },
    });
  });
}
