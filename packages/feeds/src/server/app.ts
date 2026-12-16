import {
  createConsoleRegistry,
  createConsoleServer,
  IdentityRejectedError,
  peerAddressOf,
  type ConsoleEnv,
  type ConsoleServer,
  type IdentityScheme,
} from "@shepherdjerred/console-server";
import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { ZodError, z } from "zod";
import {
  CreateUserFeedBodySchema,
  EntryViewSchema,
  MarkAllReadBodySchema,
  UpdateEntriesStateBodySchema,
  UpdateUserFeedBodySchema,
} from "@shepherdjerred/feeds/shared/contract.ts";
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
import { createFeedsService, type FeedsService } from "./service.ts";
import { feedsRouter } from "./trpc-router.ts";
import type {
  FeedsPoller,
  FeedsRepository,
  StoreMutationFailure,
} from "./types.ts";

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
  readonly reportError?: ((error: unknown) => void) | undefined;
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
  readonly reportError?: ((error: unknown) => void) | undefined;
  readonly onShutdown?: (() => Promise<void>) | undefined;
};

const EntriesQueryParamsSchema = z.strictObject({
  view: EntryViewSchema.default("unread"),
  category: z.string().min(1).optional(),
  feedId: z.coerce.number().int().positive().optional(),
  q: z.string().optional(),
  cursor: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

const FeedIdParamSchema = z.coerce.number().int().positive();

async function parseJsonPayload(request: Request): Promise<unknown> {
  const rawBody = await request.text();
  try {
    return JSON.parse(rawBody) as unknown;
  } catch {
    throw new HTTPException(400, { message: "request body is not JSON" });
  }
}

function parseOrBadRequest<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new HTTPException(400, { message: "invalid request" });
  }
  return parsed.data;
}

function registerFeedsErrorBoundary(
  app: Hono,
  surface: FeedsSurface,
  reportError?: (error: unknown) => void,
): void {
  app.onError((caught, c) => {
    if (caught instanceof HTTPException) {
      return c.json({ error: caught.message }, caught.status);
    }
    if (caught instanceof ZodError) {
      return c.json({ error: "invalid request" }, 400);
    }
    reportError?.(caught);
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

function mutationFailureResponse(
  c: Context<ConsoleEnv>,
  failure: StoreMutationFailure,
): Response {
  switch (failure.kind) {
    case "forbidden":
      return c.json({ error: failure.message }, 403);
    case "not-found":
      return c.json({ error: failure.message }, 404);
    case "conflict":
      return c.json({ error: failure.message }, 409);
    case "invalid":
      return c.json({ error: failure.message }, 400);
  }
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

/**
 * Compatibility REST routes (`/api/v1/*`). The browser uses `/trpc`; these stay
 * beside tRPC calling the same `FeedsService` handlers until their request
 * count in `feeds_http_request_duration_seconds_count` drops to zero.
 */
function registerConsoleV1Routes(
  app: Hono<ConsoleEnv>,
  service: FeedsService,
): void {
  app.get("/api/v1/summary", async (c) => c.json(await service.summary()));

  app.get("/api/v1/entries", async (c) => {
    const raw = Object.fromEntries(new URL(c.req.url).searchParams.entries());
    const parsed = parseOrBadRequest(EntriesQueryParamsSchema, raw);
    return c.json(await service.entries(parsed));
  });

  app.post("/api/v1/entries/state", async (c) => {
    const body = parseOrBadRequest(
      UpdateEntriesStateBodySchema,
      await parseJsonPayload(c.req.raw),
    );
    return c.json(await service.updateEntriesState(body));
  });

  app.post("/api/v1/entries/mark-all-read", async (c) => {
    const body = parseOrBadRequest(
      MarkAllReadBodySchema,
      await parseJsonPayload(c.req.raw),
    );
    return c.json(await service.markAllRead(body));
  });

  app.post("/api/v1/refresh", async (c) =>
    c.json(await service.refreshConsole()),
  );

  app.get("/api/v1/feeds", async (c) => c.json(await service.listFeeds()));

  app.post("/api/v1/feeds", async (c) => {
    const body = parseOrBadRequest(
      CreateUserFeedBodySchema,
      await parseJsonPayload(c.req.raw),
    );
    const created = await service.createUserFeed(body);
    return created.ok
      ? c.json(created.data, 201)
      : mutationFailureResponse(c, created);
  });

  app.patch("/api/v1/feeds/:id", async (c) => {
    const id = parseOrBadRequest(FeedIdParamSchema, c.req.param("id"));
    const body = parseOrBadRequest(
      UpdateUserFeedBodySchema,
      await parseJsonPayload(c.req.raw),
    );
    const updated = await service.updateUserFeed(id, body);
    return updated.ok
      ? c.json(updated.data)
      : mutationFailureResponse(c, updated);
  });

  app.delete("/api/v1/feeds/:id", async (c) => {
    const id = parseOrBadRequest(FeedIdParamSchema, c.req.param("id"));
    const deleted = await service.deleteUserFeed(id);
    return deleted.ok
      ? c.json(deleted.data)
      : mutationFailureResponse(c, deleted);
  });
}

function feedsMachineIdentity(auth: FeedsAuthConfig): IdentityScheme {
  return ({ request }) => {
    if (request.headers.get("authorization") === null) {
      return Promise.resolve(undefined);
    }
    const result = authenticateMachine(request, auth);
    if ("status" in result) {
      return Promise.reject(
        new IdentityRejectedError(result.status, result.error),
      );
    }
    return Promise.resolve({
      kind: "machine",
      id: "machine",
      scopes: ["refresh"],
    });
  };
}

function feedsTailscaleIdentity(auth: FeedsAuthConfig): IdentityScheme {
  return async ({ request, peerAddress }) => {
    const result = await authenticateConsole(request, peerAddress, auth);
    if ("status" in result) {
      throw new IdentityRejectedError(result.status, result.error);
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
  const service = createFeedsService({ store, poller, metrics });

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
          dependencies.reportError?.(error);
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
          return c.json({ error: principal.error }, principal.status);
        }
        return c.json(await service.refreshInternal());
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
