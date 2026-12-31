import path from "node:path";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie } from "hono/cookie";
import {
  sanitizeTimeZone,
  TIMEZONE_COOKIE_NAME,
} from "@shepherdjerred/orange/shared/timezone.ts";
import { NOOP_ORANGE_ANALYTICS } from "./analytics.ts";
import {
  classifyPublicRoute,
  ensureSecurityHeaders,
  extractClientIp,
  isAllowedOrigin,
} from "./app-security.ts";
import {
  createInternalApp,
  createMetricsApp,
  logProcedureFailure,
  logSurfaceError,
  mountStaticAndSpaRoutes,
  recordSurfaceMetrics,
  type CreateHnAppsDeps,
  type HnApps,
} from "./app-surfaces.ts";
import { hashSessionToken } from "./crypto.ts";
import { embedData, startDeadline } from "./trpc/embedded-data.ts";
import { createHnMetrics, type HnMetrics } from "./metrics.ts";
import {
  formatSetCookieHeader,
  SESSION_COOKIE_NAME,
  SESSION_TOUCH_INTERVAL_MS,
  SESSION_TTL_MS,
  SESSION_TTL_SECONDS,
  type HnTrpcContext,
  type HnViewer,
} from "./trpc/context.ts";
import { createHnTrpcRouters } from "./trpc/router.ts";

const MAX_TRPC_BODY_BYTES = 2 * 1024 * 1024;

async function resolveViewerFromCookie(
  c: Context,
  deps: CreateHnAppsDeps,
  resHeaders: Headers,
  secureCookie: boolean,
): Promise<HnViewer | null> {
  const rawToken = getCookie(c, SESSION_COOKIE_NAME);
  if (rawToken === undefined || rawToken.length === 0) return null;

  const tokenHash = hashSessionToken(rawToken, deps.secrets.sessionHmacKey);
  const found = await deps.store.findSessionByTokenHash(tokenHash);
  if (found === null) return null;

  const now = Date.now();
  if (now - found.session.lastSeenAt.getTime() > SESSION_TOUCH_INTERVAL_MS) {
    const nextExpiry = new Date(now + SESSION_TTL_MS);
    await deps.store.touchSession(found.session.id, nextExpiry);
    resHeaders.append(
      "Set-Cookie",
      formatSetCookieHeader({
        name: SESSION_COOKIE_NAME,
        value: rawToken,
        maxAgeSeconds: SESSION_TTL_SECONDS,
        secure: secureCookie,
      }),
    );
  }
  return found;
}

async function createRequestContext(
  c: Context,
  deps: CreateHnAppsDeps,
  resHeaders: Headers,
  secureCookie: boolean,
): Promise<HnTrpcContext> {
  const setCookie = (value: string, maxAgeSeconds: number) => {
    resHeaders.append(
      "Set-Cookie",
      formatSetCookieHeader({
        name: SESSION_COOKIE_NAME,
        value,
        maxAgeSeconds,
        secure: secureCookie,
      }),
    );
  };
  return {
    viewer: await resolveViewerFromCookie(c, deps, resHeaders, secureCookie),
    clientIp: extractClientIp(c),
    userAgent: c.req.header("user-agent") ?? null,
    setSessionCookie: setCookie,
    clearSessionCookie: () => {
      setCookie("", 0);
    },
  };
}

function isStateChangingMethod(method: string): boolean {
  const upper = method.toUpperCase();
  return upper !== "GET" && upper !== "HEAD" && upper !== "OPTIONS";
}

function createTrpcHandler(
  deps: CreateHnAppsDeps,
  appRouter: ReturnType<typeof createHnTrpcRouters>["appRouter"],
  secureCookie: boolean,
) {
  return async (c: Context) => {
    if (
      isStateChangingMethod(c.req.method) &&
      !isAllowedOrigin(
        c.req.header("origin"),
        deps.publicOrigin,
        deps.environment,
      )
    ) {
      return c.json({ error: "Forbidden origin" }, 403);
    }

    const response = await fetchRequestHandler({
      endpoint: "/trpc",
      req: c.req.raw,
      router: appRouter,
      createContext: ({ resHeaders }) =>
        createRequestContext(c, deps, resHeaders, secureCookie),
      onError: logProcedureFailure(deps.reportError, "public"),
    });

    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "no-store");
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  };
}

function createPublicApp(
  deps: CreateHnAppsDeps,
  appRouter: ReturnType<typeof createHnTrpcRouters>["appRouter"],
  metrics: HnMetrics,
): Hono {
  const app = new Hono();
  const secureCookie = deps.publicOrigin.startsWith("https://");
  const resolvedDistDir = path.resolve(deps.clientDistDir);

  app.onError((error, c) => {
    logSurfaceError(deps.reportError, {
      surface: "public",
      method: c.req.method,
      reqPath: c.req.path,
      error,
    });
    return c.json({ error: "Internal server error" }, 500);
  });

  app.use("*", async (c, next) => {
    const startMs = performance.now();
    await next();
    ensureSecurityHeaders(c.res.headers, deps.environment);
    recordSurfaceMetrics(metrics, {
      surface: "public",
      route: classifyPublicRoute(c.req.path),
      method: c.req.method,
      status: c.res.status,
      startMs,
    });
  });

  app.get("/healthz", (c) => c.text("ok", 200));
  app.get("/readyz", async (c) => {
    const ready = await deps.store.ping();
    return c.text(ready ? "ready" : "not ready", ready ? 200 : 503);
  });

  // Never expose metrics or internal APIs on the public listener, and do not
  // let the SPA fallback turn these paths into 200 HTML.
  app.all("/metrics", (c) => c.notFound());
  app.all("/metrics/*", (c) => c.notFound());
  app.all("/internal", (c) => c.notFound());
  app.all("/internal/*", (c) => c.notFound());

  const trpcBodyLimit = bodyLimit({ maxSize: MAX_TRPC_BODY_BYTES });
  app.use("/trpc", trpcBodyLimit);
  app.use("/trpc/*", trpcBodyLimit);

  const handleTrpc = createTrpcHandler(deps, appRouter, secureCookie);
  app.all("/trpc", handleTrpc);
  app.all("/trpc/*", handleTrpc);

  mountStaticAndSpaRoutes(app, resolvedDistDir, {
    environment: deps.environment,
    renderPage: async (c, html) => {
      const headers = new Headers();
      const deadline = startDeadline();
      try {
        const context = await Promise.race([
          createRequestContext(c, deps, headers, secureCookie),
          deadline,
        ]);
        if (context === null) {
          return { html, cacheControl: "no-cache", cookies: [] };
        }
        const caller = appRouter.createCaller(context);
        const rawTzCookie = getCookie(c, TIMEZONE_COOKIE_NAME);
        const timeZone = sanitizeTimeZone(rawTzCookie);
        const embedded = await embedData({
          html,
          caller,
          url: new URL(c.req.url),
          deadline,
          timeZone,
          renderRoute: deps.renderRoute,
          onSsrError: (ssrError) => {
            logSurfaceError(deps.reportError, {
              surface: "public",
              method: c.req.method,
              reqPath: c.req.path,
              error: ssrError,
            });
          },
        });
        const cookies = headers.getSetCookie();
        const hasSessionCookie =
          getCookie(c, SESSION_COOKIE_NAME) !== undefined;
        const canPublicCache =
          embedded.didSsr &&
          context.viewer === null &&
          !hasSessionCookie &&
          cookies.length === 0;
        return {
          html: embedded.html,
          // Anonymous SSR pages can be cached briefly at the edge/browser;
          // signed-in pages stay private (`no-cache`, not `no-store`, so
          // browser back/forward cache still works).
          cacheControl: canPublicCache
            ? "public, max-age=15, stale-while-revalidate=60"
            : context.viewer === null
              ? "no-cache"
              : "private, no-cache",
          vary: "Cookie",
          cookies,
        };
      } catch (error) {
        // The page still works, and asks for its data itself.
        logSurfaceError(deps.reportError, {
          surface: "public",
          method: c.req.method,
          reqPath: c.req.path,
          error,
        });
        return { html, cacheControl: "no-cache", cookies: [] };
      }
    },
  });
  return app;
}

export function createHnApps(deps: CreateHnAppsDeps): HnApps {
  const metrics = deps.metrics ?? createHnMetrics();
  const { appRouter, internalRouter } = createHnTrpcRouters({
    store: deps.store,
    upstream: deps.upstream,
    proxy: deps.proxy,
    behavior: deps.behavior,
    categorizer: deps.categorizer,
    secrets: deps.secrets,
    analytics: deps.analytics ?? NOOP_ORANGE_ANALYTICS,
  });

  return {
    publicApp: createPublicApp(deps, appRouter, metrics),
    internalApp: createInternalApp(deps, internalRouter, metrics),
    metricsApp: createMetricsApp(deps, metrics),
    metrics,
  };
}
