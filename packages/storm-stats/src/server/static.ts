import path from "node:path";
import type { Hono, MiddlewareHandler } from "hono";
import { secureHeaders } from "hono/secure-headers";
import type { ViewerRole } from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  formatDocumentTitle,
  isValidSpaRoute,
  matchSpaPath,
  spaPageTitle,
  staticPageTitle,
} from "@shepherdjerred/storm-stats/shared/routes.ts";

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
    throw new Error("storm-stats index.html has no <title> element");
  }
  const title = formatDocumentTitle(pageTitle);
  return html.replace(TITLE_ELEMENT, `<title>${escapeHtml(title)}</title>`);
}

/**
 * Mounts SPA static asset and HTML fallback routes on a Hono app.
 *
 * Must be registered AFTER `/api/*` routes and `/api/*` 404 catch-alls so
 * unmatched API endpoints never fall back to `index.html`.
 */
export function attachSpaStaticRoutes(
  app: Hono,
  clientRoot: string,
  viewer: ViewerRole,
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

    const indexFile = await resolveSafeClientFile(clientRoot, "index.html");
    if (indexFile === null) {
      return c.text("not found", 404);
    }
    // A 404 is titled as one, so a staff page's name never reaches the
    // public listener.
    const valid = isValidSpaRoute(reqPath, viewer);
    const pageTitle = valid
      ? spaPageTitle(matchSpaPath(reqPath))
      : staticPageTitle("not-found");
    return new Response(withPageTitle(await indexFile.text(), pageTitle), {
      status: valid ? 200 : 404,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-cache",
      },
    });
  });
}
