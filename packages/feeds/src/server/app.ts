import {
  createConsoleRegistry,
  createConsoleServer,
  IdentityRejectedError,
  machineToken,
  peerAddressOf,
  reportRejectedMachine,
  type ConsoleServer,
  type IdentityScheme,
  type ReportError,
} from "@shepherdjerred/console-server";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { routePath } from "hono/route";
import { ZodError } from "zod";
import {
  authenticateConsole,
  authenticateMachine,
  parseTrustedProxyBlockList,
  type FeedsAuthConfig,
} from "./auth.ts";
import {
  createGoogleReaderRoutes,
  type CreateGoogleReaderRoutesDeps,
} from "./greader.ts";
import {
  classifyFeedsRoute,
  createFeedsMetrics,
  PROMETHEUS_CONTENT_TYPE,
  type FeedsMetrics,
  type FeedsSurface,
} from "./metrics.ts";
import {
  parseRetentionRequest,
  registerConsoleV1Routes,
} from "./rest-routes.ts";
import { createFeedsService } from "./service.ts";
import { feedsRouter } from "./trpc-router.ts";
import type { FeedsPoller, FeedsRepository } from "./types.ts";

export type ReaderCredentialsConfig = {
  readonly readerUser: string;
  readonly readerPassword: string;
  readonly writeTokenSecret: string;
};

export type FeedsReaderAppDependencies = {
  readonly store: FeedsRepository;
  readonly poller: FeedsPoller;
  readonly reader: ReaderCredentialsConfig;
  readonly metrics?: FeedsMetrics | undefined;
  readonly nowSeconds?: (() => number) | undefined;
  readonly reportError?: ReportError | undefined;
};

export type FeedsConsoleServerDependencies = {
  readonly store: FeedsRepository;
  readonly poller: FeedsPoller;
  readonly auth: FeedsAuthConfig;
  readonly reader?: ReaderCredentialsConfig | undefined;
  readonly port?: number | undefined;
  readonly hostname?: string | undefined;
  readonly idleTimeout?: number | undefined;
  readonly clientRoot?: string | undefined;
  readonly metrics?: FeedsMetrics | undefined;
  readonly nowSeconds?: (() => number) | undefined;
  readonly reportError?: ReportError | undefined;
  readonly onShutdown?: (() => Promise<void>) | undefined;
};

function registerFeedsErrorBoundary(
  app: Hono,
  surface: FeedsSurface,
  reportError?: ReportError,
): void {
  app.onError((caught, c) => {
    if (caught instanceof HTTPException) {
      return c.json({ error: caught.message }, caught.status);
    }
    if (caught instanceof ZodError) {
      return c.json({ error: "invalid request" }, 400);
    }
    reportError?.(caught, {
      service: "feeds",
      surface,
      method: c.req.method,
      route: routePath(c),
    });
    console.error(
      JSON.stringify({
        level: "error",
        service: "feeds",
        surface,
        method: c.req.method,
        path: c.req.path,
        message: "feeds_unhandled_request_error",
        error: caught instanceof Error ? caught.message : String(caught),
      }),
    );
    return c.json({ error: "internal error" }, 500);
  });
}

function attachRequestMetrics(
  app: Hono,
  metrics: FeedsMetrics,
  surface: FeedsSurface,
  hasClient: boolean,
): void {
  app.use("*", async (c, next) => {
    await next();
    const route = classifyFeedsRoute(
      surface,
      c.req.method,
      c.req.path,
      hasClient,
    );
    metrics.recordRequest(surface, route, c.res.status);
  });
}

function buildReaderDeps(
  store: FeedsRepository,
  poller: FeedsPoller,
  reader: ReaderCredentialsConfig,
  nowSeconds: (() => number) | undefined,
): CreateGoogleReaderRoutesDeps {
  return {
    store,
    poller,
    readerUser: reader.readerUser,
    readerPassword: reader.readerPassword,
    writeTokenSecret: reader.writeTokenSecret,
    nowSeconds,
  };
}

/**
 * Isolated public Reader API listener (`feeds.sjer.red` on port 7431).
 * Serves ONLY `/healthz` and `/api/greader.php/*`; console UI, `/api/v1/*`,
 * `/trpc/*`, `/metrics`, and `/internal/*` are unmounted and return 404.
 */
export function createFeedsReaderApp(
  dependencies: FeedsReaderAppDependencies,
): Hono {
  const metrics = dependencies.metrics ?? createFeedsMetrics();
  const app = new Hono();
  registerFeedsErrorBoundary(app, "reader", dependencies.reportError);
  attachRequestMetrics(app, metrics, "reader", false);
  app.get("/healthz", (c) => c.text("ok"));
  app.route(
    "/api/greader.php",
    createGoogleReaderRoutes(
      buildReaderDeps(
        dependencies.store,
        dependencies.poller,
        dependencies.reader,
        dependencies.nowSeconds,
      ),
    ),
  );
  return app;
}

function feedsMachineIdentity(auth: FeedsAuthConfig): IdentityScheme {
  const { machineToken: machine, assistantToken: assistant } = auth;
  return machineToken({
    credentials: [
      ...(machine === undefined || machine.length === 0
        ? []
        : [
            { id: "machine", token: machine, scopes: ["refresh", "retention"] },
          ]),
      ...(assistant === undefined || assistant.length === 0
        ? []
        : [{ id: "iris", token: assistant, scopes: ["reader"] }]),
    ],
  });
}

function feedsTailscaleIdentity(auth: FeedsAuthConfig): IdentityScheme {
  return async ({ request, peerAddress }) => {
    const result = await authenticateConsole(request, peerAddress, auth);
    if ("status" in result) {
      throw new IdentityRejectedError(result.status, result.error, {
        reported: result.status === 503,
      });
    }
    const rawName = request.headers.get("tailscale-user-name")?.trim();
    return {
      kind: "viewer",
      login: result.login,
      displayName: rawName !== undefined && rawName.length > 0 ? rawName : null,
    };
  };
}

function isConsoleAuthExemptPath(pathname: string): boolean {
  return (
    pathname === "/healthz" ||
    pathname === "/readyz" ||
    pathname === "/metrics" ||
    pathname === "/internal/refresh" ||
    pathname === "/internal/retention" ||
    pathname === "/trpc" ||
    pathname.startsWith("/trpc/") ||
    pathname === "/api/greader.php" ||
    pathname.startsWith("/api/greader.php/")
  );
}

/**
 * Primary console + internal + optional Reader API server on
 * `@shepherdjerred/console-server`.
 */
export function createFeedsConsoleServer(
  dependencies: FeedsConsoleServerDependencies,
): ConsoleServer {
  if (typeof dependencies.auth.trustedProxyAddresses !== "function") {
    parseTrustedProxyBlockList(dependencies.auth.trustedProxyAddresses);
  }
  const { store, poller, auth, clientRoot } = dependencies;
  const metrics = dependencies.metrics ?? createFeedsMetrics();
  const registry = createConsoleRegistry("feeds");
  const service = createFeedsService({
    store,
    poller,
    metrics,
    nowSeconds: dependencies.nowSeconds,
  });

  return createConsoleServer({
    name: "feeds",
    port: dependencies.port ?? 7430,
    ...(dependencies.hostname === undefined
      ? {}
      : { hostname: dependencies.hostname }),
    ...(dependencies.idleTimeout === undefined
      ? {}
      : { idleTimeout: dependencies.idleTimeout }),
    identity: [feedsMachineIdentity(auth), feedsTailscaleIdentity(auth)],
    metrics: { registry },
    health: {
      ready: {
        database: async () => {
          await store.summary();
          return true;
        },
      },
    },
    middleware: (app) => {
      app.use(async (c, next) => {
        await next();
        const route = classifyFeedsRoute(
          "console",
          c.req.method,
          c.req.path,
          clientRoot !== undefined,
        );
        metrics.recordRequest("console", route, c.res.status);
      });

      app.get("/metrics", async (c) => {
        const feedsMetricsText = metrics.render(await store.summary());
        let kitMetricsText = "";
        try {
          kitMetricsText = await registry.metrics();
        } catch (error) {
          dependencies.reportError?.(error, { operation: "collect-metrics" });
        }
        const body =
          kitMetricsText.length > 0
            ? `${feedsMetricsText}${kitMetricsText}`
            : feedsMetricsText;
        return c.body(body, 200, {
          "Content-Type": PROMETHEUS_CONTENT_TYPE,
          "Cache-Control": "no-store",
        });
      });

      app.use(async (c, next) => {
        if (isConsoleAuthExemptPath(c.req.path)) {
          return next();
        }
        const principal = await authenticateConsole(
          c.req.raw,
          peerAddressOf(c),
          auth,
        );
        return "status" in principal
          ? c.json({ error: principal.error }, principal.status)
          : next();
      });
    },
    trpc: {
      router: feedsRouter,
      createContext: (input) => ({ ...input, service }),
    },
    ...(clientRoot === undefined ? {} : { staticDir: clientRoot }),
    routes: (app) => {
      app.post("/internal/refresh", async (c) => {
        const principal = authenticateMachine(c.req.raw, auth);
        if ("status" in principal) {
          reportRejectedMachine({
            operation: "refresh-auth",
            route: "/internal/refresh",
          });
          return c.json({ error: principal.error }, principal.status);
        }
        return c.json(await service.refreshInternal());
      });
      app.post("/internal/retention", async (c) => {
        const principal = authenticateMachine(c.req.raw, auth);
        if ("status" in principal) {
          reportRejectedMachine({
            operation: "retention-auth",
            route: "/internal/retention",
          });
          return c.json({ error: principal.error }, principal.status);
        }
        const body = await parseRetentionRequest(c.req.raw);
        return c.json(await service.runRetention(body));
      });
      app.all("/internal/*", (c) => c.json({ error: "Not found" }, 404));

      if (dependencies.reader !== undefined) {
        app.route(
          "/api/greader.php",
          createGoogleReaderRoutes(
            buildReaderDeps(
              store,
              poller,
              dependencies.reader,
              dependencies.nowSeconds,
            ),
          ),
        );
      }

      registerConsoleV1Routes(app, service);
      app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));
    },
    ...(dependencies.reportError === undefined
      ? {}
      : { onError: dependencies.reportError }),
    ...(dependencies.onShutdown === undefined
      ? {}
      : { onShutdown: dependencies.onShutdown }),
  });
}
