import {
  consoleErrorReportingFromEnv,
  createConsoleServer,
  IdentityRejectedError,
  reportableTRPCError,
  reportConsoleError,
  traceRequest,
  type ConsoleServer,
} from "@shepherdjerred/console-server";
import {
  CREDENTIALLESS_MESSAGE,
  flagsEvaluationRouter,
} from "@shepherdjerred/feature-flags/flags-evaluation-router.ts";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { getHTTPStatusCodeFromError } from "@trpc/server/http";
import { Hono } from "hono";
import {
  actorFor,
  FLAGS_ACTOR_HEADER,
  registerAuditRoutes,
  type FlagsManagementEnv,
} from "./audit-routes.ts";
import {
  flagsIdentity,
  parseTrustedProxyBlockList,
  principalOf,
  type FlagsAuthConfig,
  type FlagsPrincipal,
} from "./auth.ts";
import { FlagsChangeBus } from "./live/change-bus.ts";
import {
  mentionsOptionsFromEnv,
  type FlagsMentionsOptions,
} from "./mentions/index.ts";
import { drainMiddleware, type FlagsDrain } from "./drain.ts";
import {
  attachErrorHandler,
  attachRequestMetrics,
  deploymentId,
  evaluationContext,
  readBody,
  registerEvaluationRoutes,
  writeFailure,
} from "./evaluation.ts";
import { createFlagsMetrics, type FlagsMetrics } from "./metrics.ts";
import {
  toFlagsRepository,
  type FlagsRepository,
  type FlagsStoreInput,
} from "./repository.ts";
import type { FlagsReadiness } from "./readiness/database.ts";
import {
  ApplyBodySchema,
  CreateMissingBodySchema,
  RetireBodySchema,
} from "./schema.ts";
import { diffView, flagsRouter } from "./trpc-router.ts";
import {
  createFlagsUsageTracker,
  usageView,
  type FlagsUsageTracker,
} from "./usage.ts";

const SNAPSHOT = /^\/v1\/deployments\/[^/]+\/[^/]+\/snapshot$/u;
const CREDENTIALLESS_REJECTION = { error: CREDENTIALLESS_MESSAGE } as const;

export type FlagsEvaluationAppDependencies = {
  readonly store: FlagsStoreInput;
  readonly metrics?: FlagsMetrics;
  /** Records consumer snapshot fetches and evaluations; shared with management. */
  readonly usage?: FlagsUsageTracker;
  /** The process's shutdown drain; a draining listener reports itself unready. */
  readonly drain?: FlagsDrain;
  /** PostgreSQL's reachability; absent on a local SQLite store. */
  readonly database?: FlagsReadiness;
};

export type FlagsAppDependencies = {
  readonly store: FlagsStoreInput;
  readonly auth: FlagsAuthConfig;
  /** Built operator client. Absent in tests and before `vite build`. */
  readonly clientRoot?: string;
  readonly metrics?: FlagsMetrics;
  /** Serves `usage`; the evaluation app records into the same one. */
  readonly usage?: FlagsUsageTracker;
  /** Publishes committed management writes to live subscribers. */
  readonly changes?: FlagsChangeBus;
  /** Upstream Tracker/Incidents backlink configuration for `flags.mentions`. */
  readonly mentions?: FlagsMentionsOptions;
  /** @default 7360 */
  readonly port?: number;
  readonly hostname?: string;
  /** Runs after the management listener drains. */
  readonly onShutdown?: () => Promise<void>;
  /** The process's shutdown drain, shared with the evaluation listener. */
  readonly drain?: FlagsDrain;
  /** PostgreSQL's reachability, shared with the evaluation listener. */
  readonly database?: FlagsReadiness;
};

/**
 * Credentialless evaluation surface for the dedicated in-cluster port. Serves
 * health and readiness, snapshots, and boolean evaluation only, over REST (`/v1`) and tRPC
 * (`/trpc`: `evaluation.snapshot`, `evaluation.evaluate`); management routes,
 * static UI assets, and operator headers are not mounted here.
 */
export function createFlagsEvaluationApp({
  store: storeInput,
  metrics,
  usage = createFlagsUsageTracker(),
  drain,
  database,
}: FlagsEvaluationAppDependencies) {
  const store = toFlagsRepository(storeInput);
  const resolvedMetrics = metrics ?? createFlagsMetrics(store);
  const app = new Hono();
  attachErrorHandler(app);
  // Exported by the process-wide SDK the management server starts.
  app.use("*", async (c, next) => {
    await traceRequest(c, { tracerName: "flags-evaluation" }, next);
  });
  app.use("*", drainMiddleware(drain));
  attachRequestMetrics(app, "*", resolvedMetrics, "evaluation");
  app.get("/healthz", (c) => c.text("ok"));
  // The kubelet's readiness probe: this listener is what consumers need, and
  // a draining process leaves the Service before it stops. Without the
  // database every read here fails, so leaving the Service costs consumers
  // nothing: they hold their last snapshot either way. `/healthz` never asks.
  app.get("/readyz", async (c) => {
    if (drain?.draining() === true) return c.text("draining", 503);
    return (await database?.ready()) === false
      ? c.text("database unavailable", 503)
      : c.text("ready", 200);
  });
  app.use("/v1/*", async (c, next) =>
    c.req.header("authorization") === undefined
      ? next()
      : c.json(CREDENTIALLESS_REJECTION, 401),
  );
  registerEvaluationRoutes(app, store, usage);
  const handleTRPC = async (c: { req: { raw: Request } }) =>
    fetchRequestHandler({
      endpoint: "/trpc",
      req: c.req.raw,
      router: flagsEvaluationRouter,
      onError: ({ error, path, type }) => {
        if (getHTTPStatusCodeFromError(error) >= 500) {
          reportConsoleError(reportableTRPCError(error), {
            service: "flags-evaluation",
            route: `/trpc/${path ?? ""}`,
            operation: type,
          });
        }
      },
      createContext: () => ({
        evaluation: evaluationContext({
          store,
          request: c.req.raw,
          surface: "evaluation",
          metrics: resolvedMetrics,
          usage,
        }),
      }),
    });
  app.all("/trpc", handleTRPC);
  app.all("/trpc/*", handleTRPC);
  return app;
}

/**
 * The `/v1` REST API on the management port, unchanged by the move to tRPC:
 * it stays until its callers have moved (README, REST callers). Its own error
 * handler keeps the `{ error }` bodies and 400s callers parse.
 */
function registerRestApi(
  app: Hono<FlagsManagementEnv>,
  {
    store,
    usage,
    metrics,
    changes,
  }: {
    store: FlagsRepository;
    usage: FlagsUsageTracker;
    metrics: FlagsMetrics;
    changes: FlagsChangeBus;
  },
): void {
  attachRequestMetrics(app, "/v1/*", metrics, "management");

  app.use("/v1/*", async (c, next) => {
    const path = c.req.path;
    const credentialless =
      (c.req.method === "POST" && path === "/v1/evaluate") ||
      (c.req.method === "GET" && SNAPSHOT.test(path));
    if (credentialless) {
      return c.req.header("authorization") === undefined
        ? next()
        : c.json(CREDENTIALLESS_REJECTION, 401);
    }
    let principal;
    try {
      // `identityOf(c)`, through this app's wider variables.
      principal = principalOf(await c.var.identity());
    } catch (error) {
      if (error instanceof IdentityRejectedError) {
        return c.json({ error: error.message }, error.status);
      }
      throw error;
    }
    if (principal === undefined) {
      return c.json({ error: "authenticated private ingress required" }, 401);
    }
    c.set("principal", principal);
    return next();
  });

  app.get("/v1/deployments", async (c) =>
    c.json({ deployments: await store.list() }),
  );

  app.get("/v1/usage", async (c) => c.json(await usageView(usage, store)));

  app.get("/v1/diff", async (c) => c.json(await diffView(store)));

  app.get("/v1/deployments/:catalog/:stage", async (c) => {
    const id = deploymentId(c.req.param("catalog"), c.req.param("stage"));
    const document = await store.document(id);
    return document === undefined
      ? c.json({ error: "unknown deployment" }, 404)
      : c.json(document);
  });

  registerEvaluationRoutes(app, store);

  app.get("/v1/deployments/:catalog/:stage/flags/:key", async (c) => {
    const id = deploymentId(c.req.param("catalog"), c.req.param("stage"));
    const found = await store.flag(id, c.req.param("key"));
    if (found === undefined) {
      return c.json(
        (await store.revision(id)) === undefined
          ? { error: "unknown deployment" }
          : { error: "FLAG_NOT_FOUND" },
        404,
      );
    }
    return c.json(found);
  });

  app.post("/v1/deployments/:catalog/:stage/apply", async (c) => {
    const id = deploymentId(c.req.param("catalog"), c.req.param("stage"));
    const body = ApplyBodySchema.parse(await readBody(c.req.raw));
    const result = await store.apply(
      id,
      body.expectedRevision,
      body.flags,
      actorFor(c),
    );
    if (result.ok) {
      changes.publish({
        deployment: id,
        revision: result.revision,
        kind: "apply",
        keys: body.flags.map((flag) => flag.key),
      });
      return c.json({ revision: result.revision });
    }
    return writeFailure(c, result.failure);
  });

  app.post("/v1/deployments/:catalog/:stage/create-missing", async (c) => {
    const id = deploymentId(c.req.param("catalog"), c.req.param("stage"));
    const body = CreateMissingBodySchema.parse(await readBody(c.req.raw));
    const result = await store.createMissing(id, body.flags, actorFor(c));
    if (result.ok) {
      if (result.created.length > 0) {
        changes.publish({
          deployment: id,
          revision: result.revision,
          kind: "create-missing",
          keys: result.created,
        });
      }
      return c.json({ revision: result.revision, created: result.created });
    }
    return writeFailure(c, result.failure);
  });

  app.post("/v1/deployments/:catalog/:stage/retire", async (c) => {
    const id = deploymentId(c.req.param("catalog"), c.req.param("stage"));
    const body = RetireBodySchema.parse(await readBody(c.req.raw));
    const result = await store.retire(
      id,
      body.expectedRevision,
      body.keys,
      actorFor(c),
    );
    if (!result.ok) {
      return result.failure.kind === "missing"
        ? c.json({ error: "retire refused", missing: result.failure.keys }, 409)
        : writeFailure(c, result.failure);
    }
    changes.publish({
      deployment: id,
      revision: result.revision,
      kind: "retire",
      keys: body.keys,
    });
    return c.json({ revision: result.revision });
  });

  registerAuditRoutes(app, store);
}

/**
 * The management listener on the console server kit: health, `/readyz`,
 * `/metrics`, request logs, identity, the tRPC management API at `/trpc` (with
 * the credentialless `evaluation.snapshot`), the operator client, and the `/v1`
 * REST API (management plus credentialless snapshot and evaluate for tooling).
 */
export function createFlagsServer(
  dependencies: FlagsAppDependencies,
): ConsoleServer<{ principal: FlagsPrincipal }> {
  if (typeof dependencies.auth.trustedProxyAddresses !== "function") {
    parseTrustedProxyBlockList(dependencies.auth.trustedProxyAddresses);
  }
  const store = toFlagsRepository(dependencies.store);
  const metrics = dependencies.metrics ?? createFlagsMetrics(store);
  const usage = dependencies.usage ?? createFlagsUsageTracker();
  const changes = dependencies.changes ?? new FlagsChangeBus();

  const server = createConsoleServer<
    typeof flagsRouter,
    { principal: FlagsPrincipal }
  >({
    name: "flags",
    errorReporting: consoleErrorReportingFromEnv(),
    port: dependencies.port ?? 7360,
    ...(dependencies.hostname === undefined
      ? {}
      : { hostname: dependencies.hostname }),
    identity: [flagsIdentity(dependencies.auth)],
    middleware: (app) => {
      app.use("*", drainMiddleware(dependencies.drain));
      // tRPC SSE subscriptions open a 200 stream before createContext or
      // procedure middleware runs; gate `/trpc/events.changes` here so
      // unauthenticated callers receive HTTP 401/403.
      app.use("/trpc/events.changes", async (c, next) => {
        let principal;
        try {
          principal = principalOf(await c.var.identity());
        } catch (error) {
          if (error instanceof IdentityRejectedError) {
            return c.json(
              {
                error: {
                  message: error.message,
                  data: {
                    code: error.status === 403 ? "FORBIDDEN" : "UNAUTHORIZED",
                  },
                },
              },
              error.status,
            );
          }
          throw error;
        }
        if (principal === undefined) {
          return c.json(
            {
              error: {
                message: "authenticated private ingress required",
                data: { code: "UNAUTHORIZED" },
              },
            },
            401,
          );
        }
        return next();
      });
    },
    health: {
      ready: {
        serving: () => Promise.resolve(dependencies.drain?.draining() !== true),
        ...(dependencies.database === undefined
          ? {}
          : { database: dependencies.database.ready }),
      },
    },
    metrics: { registry: metrics.registry },
    trpc: {
      router: flagsRouter,
      createContext: (input) => ({
        ...input,
        store,
        usage,
        changes,
        mentions: dependencies.mentions ?? mentionsOptionsFromEnv(),
        actorLabel: input.request.headers.get(FLAGS_ACTOR_HEADER) ?? undefined,
        requestPath: new URL(input.request.url).pathname,
        evaluation: evaluationContext({
          store,
          request: input.request,
          surface: "management",
          metrics,
        }),
      }),
    },
    ...(dependencies.clientRoot === undefined
      ? {}
      : { staticDir: dependencies.clientRoot }),
    routes: (app) => {
      registerRestApi(app, { store, usage, metrics, changes });
    },
    ...(dependencies.onShutdown === undefined
      ? {}
      : { onShutdown: dependencies.onShutdown }),
  });
  attachErrorHandler(server.app);
  return server;
}
