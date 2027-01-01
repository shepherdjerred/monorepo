import {
  identityOf,
  type ConsoleIdentity,
  type ConsoleServerOptions,
  type IdentityScheme,
} from "@shepherdjerred/console-server";
import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import { ArtifactsError } from "#application/errors.ts";
import type { Caller } from "#application/types.ts";
import {
  humanActor,
  parseActorHeader,
  upsertActor,
} from "#application/actors.ts";
import type { Services } from "#application/services.ts";
import { MAX_WORKBOOK_SNAPSHOT_BYTES } from "#application/workbook/storage.ts";
import type { ChangeHub } from "#infrastructure/change-hub.ts";
import type { Metrics } from "#infrastructure/metrics.ts";
import type { ObjectStore } from "#infrastructure/object-store.ts";
import { appHeaders } from "#domain/csp.ts";
import { checkCsrf, isBrowserRequest } from "#domain/csrf.ts";
import {
  GuideReferenceSchema,
  guideIndex,
  renderGuide,
} from "./agent-guide.ts";
import {
  assistantActor,
  assistantIdentity,
  assistantMayCall,
} from "./assistant-access.ts";
import { operatorLogin } from "./auth.ts";
import { databaseReady, probeKind } from "./health.ts";
import { appRouter, type AppRouter } from "./router.ts";
import { trpcErrorOf, type HostClass } from "./rpc.ts";
import {
  registerStreamRoutes,
  type StreamOptions,
  type StreamStats,
} from "./streams.ts";
import { registerUploadRoutes, type AppHostEnv } from "./uploads-route.ts";

export type AppHostOptions = {
  services: Services;
  store: ObjectStore;
  hub: ChangeHub;
  stats: StreamStats;
  metrics: Metrics;
  origins: { app: string; content: string };
  operatorLogins: () => Promise<string[]>;
  /** Iris's limited token (`assistant-access.ts`). */
  assistantToken?: string | undefined;
  /** The built browser client; defaults to this package's `dist/client`. */
  clientRoot?: string;
  heartbeatMs?: number;
};

const BUILT_CLIENT = new URL("../../dist/client", import.meta.url).pathname;
const TRPC_BODY_LIMIT = 1024 * 1024;
const workbookPayload = bodyLimit({
  maxSize: MAX_WORKBOOK_SNAPSHOT_BYTES + TRPC_BODY_LIMIT,
});
const standardPayload = bodyLimit({ maxSize: TRPC_BODY_LIMIT });

function routeName(path: string): string {
  if (path.startsWith("/trpc")) return "trpc";
  if (path === "/healthz" || path === "/readyz") return "health";
  if (path.startsWith("/api/uploads")) return "upload";
  if (path.startsWith("/api/feedback")) return "feedback_stream";
  if (path.startsWith("/api/events")) return "events_stream";
  if (path.startsWith("/agent")) return "agent";
  return path.startsWith("/_t") || path.startsWith("/_p") ? "blocked" : "ui";
}

/**
 * Tailscale sets the login on every proxied request and strips client
 * copies, and the app host is reachable only through that proxy: the header
 * names the viewer (the trust rule Artifacts has always had).
 */
export const tailscaleLogin: IdentityScheme = ({ request }) => {
  const login = operatorLogin(request.headers);
  return Promise.resolve(
    login === null ? undefined : { kind: "viewer", login, displayName: null },
  );
};

/**
 * A browser acts as the operator it is logged in as; any other caller as the
 * agent its `X-Artifacts-Actor` header names. Iris's token always acts as Iris.
 */
async function callerOf(
  services: Services,
  identity: ConsoleIdentity,
  headers: Headers,
) {
  const named = () => parseActorHeader(headers.get("X-Artifacts-Actor"));
  const actor =
    identity.kind === "machine"
      ? assistantActor(named())
      : isBrowserRequest(headers.get("Sec-Fetch-Site"))
        ? humanActor(operatorLogin(headers) ?? "")
        : named();
  return upsertActor(services.deps.db, actor);
}

/**
 * The app host on the console server kit: the UI, `/trpc`, `/api` and
 * `/agent`. It never streams object bytes, sends no CORS headers, and answers
 * `/_t/*` and `/_p/*` with 404. Identity is the verified Tailscale login, or
 * Iris's limited token (`assistant-access.ts`);
 * browsers are protected from cross-site requests by the CSRF rules in
 * `domain/csrf.ts`.
 */
export function appHostOptions(
  options: AppHostOptions,
): Pick<
  ConsoleServerOptions<AppRouter, { caller: Caller }>,
  "identity" | "middleware" | "trpc" | "staticDir" | "routes" | "health"
> {
  const { services } = options;
  const hostClass: HostClass = "app";
  // The SSE routes and the `events.live` subscription share one stream kit.
  const live: StreamOptions = {
    services,
    hub: options.hub,
    stats: options.stats,
    ...(options.heartbeatMs === undefined
      ? {}
      : { heartbeatMs: options.heartbeatMs }),
  };

  function middleware(app: Hono<AppHostEnv>): void {
    app.use(async (c, next) => {
      await next();
      for (const [name, value] of Object.entries(
        appHeaders(options.origins.content),
      ))
        c.res.headers.set(name, value);
      options.metrics.requests({
        host: "app",
        route: routeName(c.req.path),
        status: c.res.status,
      });
    });

    // Login gate, then CSRF, in front of everything but the probes: the
    // ingress and Delivery probe without an identity, and probes reveal
    // nothing. A rejected request reaches no handler and touches no data.
    app.use(async (c, next) => {
      if (probeKind(c.req.method, c.req.path) !== null) return next();
      const identity = await identityOf(c);
      const logins = await options.operatorLogins();
      const allowed =
        identity.kind === "machine"
          ? assistantMayCall(c.req.method, c.req.path)
          : identity.kind === "viewer" && logins.includes(identity.login);
      if (!allowed) {
        options.metrics.csrfRejection("login");
        return c.json({ error: "Forbidden" }, 403);
      }
      const headers = c.req.raw.headers;
      const rejection = checkCsrf({
        method: c.req.method,
        appOrigin: options.origins.app,
        origin: headers.get("Origin"),
        fetchSite: headers.get("Sec-Fetch-Site"),
        fetchMode: headers.get("Sec-Fetch-Mode"),
        fetchDest: headers.get("Sec-Fetch-Dest"),
      });
      if (rejection !== null) {
        options.metrics.csrfRejection(rejection);
        return c.json({ error: "Cross-site request rejected" }, 403);
      }
      return next();
    });

    // Workbooks accept a bounded typed snapshot. Other file bytes use upload routes.
    app.use(
      "/trpc/*",
      createMiddleware<AppHostEnv>((c, next) => {
        const path = c.req.path;
        return path === "/trpc/workbooks.create" ||
          path === "/trpc/workbooks.applyOps"
          ? workbookPayload(c, next)
          : standardPayload(c, next);
      }),
    );
    // Maintenance is the internal host's; its procedures also refuse here.
    app.all("/trpc/maintenance.*", (c) => c.json({ error: "Not found" }, 404));
  }

  async function limits() {
    const { settings } = services.deps;
    const [
      maxFileBytes,
      maxVersionBytes,
      maxFiles,
      feedbackSettleSeconds,
      boardIdleDays,
      archiveGraceDays,
    ] = await Promise.all([
      settings.value("maxFileBytes"),
      settings.value("maxVersionBytes"),
      settings.value("maxFiles"),
      settings.value("feedbackSettleSeconds"),
      settings.value("boardIdleDays"),
      settings.value("archiveGraceDays"),
    ]);
    return {
      maxFileBytes,
      maxVersionBytes,
      maxFiles,
      feedbackSettleSeconds,
      boardIdleDays,
      archiveGraceDays,
    };
  }

  function routes(app: Hono<AppHostEnv>): void {
    // Content never comes from the app origin.
    app.all("/_t", (c) => c.json({ error: "Not found" }, 404));
    app.all("/_t/*", (c) => c.json({ error: "Not found" }, 404));
    app.all("/_p", (c) => c.json({ error: "Not found" }, 404));
    app.all("/_p/*", (c) => c.json({ error: "Not found" }, 404));

    app.get("/agent/index.json", async (c) =>
      c.json(guideIndex(await limits())),
    );
    app.get("/agent/SKILL.md", async (c) =>
      c.text(renderGuide(await limits()).SKILL, 200, {
        "Content-Type": "text/markdown; charset=utf-8",
      }),
    );
    app.get("/agent/reference/:file", async (c) => {
      const file = c.req.param("file");
      const reference = GuideReferenceSchema.safeParse(
        file.replace(/\.md$/u, ""),
      );
      if (!reference.success || !file.endsWith(".md"))
        return c.json({ error: "Not found" }, 404);
      return c.text(renderGuide(await limits())[reference.data], 200, {
        "Content-Type": "text/markdown; charset=utf-8",
      });
    });
    app.all("/agent/*", (c) => c.json({ error: "Not found" }, 404));

    // Everything below acts as someone.
    app.use(
      "/api/*",
      createMiddleware<AppHostEnv>(async (c, next) => {
        c.set(
          "caller",
          await callerOf(services, await identityOf(c), c.req.raw.headers),
        );
        await next();
      }),
    );
    registerUploadRoutes(app, { services, store: options.store });
    registerStreamRoutes(app, live);
    app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));
  }

  return {
    identity: [assistantIdentity(options.assistantToken), tailscaleLogin],
    middleware,
    trpc: {
      router: appRouter,
      createContext: async ({ identity, request, requestId }) => {
        try {
          return {
            requestId,
            hostClass,
            caller: await callerOf(services, identity, request.headers),
            services,
            live,
          };
        } catch (error) {
          throw error instanceof ArtifactsError ? trpcErrorOf(error) : error;
        }
      },
    },
    staticDir: options.clientRoot ?? BUILT_CLIENT,
    routes,
    health: { ready: { database: databaseReady(services.deps.db) } },
  };
}
