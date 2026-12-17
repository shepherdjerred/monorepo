import {
  createConsoleServer,
  IdentityRejectedError,
  reportConsoleError,
  type ConsoleEnv,
  type ConsoleServer,
} from "@shepherdjerred/console-server";
import {
  CREDENTIALLESS_MESSAGE,
  flagsEvaluationRouter,
  FlagsEvaluateInputSchema,
} from "@shepherdjerred/feature-flags/flags-evaluation-router.ts";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { Hono, type Env } from "hono";
import { HTTPException } from "hono/http-exception";
import { ZodError } from "zod";
import type { FlagValue } from "@shepherdjerred/feature-flags/evaluate.ts";
import type { FlagValueKeyIssue } from "@shepherdjerred/feature-flags/flag-write-validation.ts";
import {
  flagsIdentity,
  parseTrustedProxyBlockList,
  principalOf,
  type FlagsAuthConfig,
} from "./auth.ts";
import {
  ApplyBodySchema,
  CreateMissingBodySchema,
  RetireBodySchema,
} from "./schema.ts";
import {
  evaluationContext,
  readEvaluation,
  readSnapshot,
} from "./evaluation.ts";
import { drainMiddleware, type FlagsDrain } from "./drain.ts";
import {
  classifyFlagsRoute,
  createFlagsMetrics,
  type FlagsMetrics,
  type FlagsSurface,
} from "./metrics.ts";
import type { FlagStore } from "./store.ts";
import { diffView, flagsRouter } from "./trpc-router.ts";
import {
  createFlagsUsageTracker,
  usageView,
  type FlagsUsageTracker,
} from "./usage.ts";
import {
  actorFor,
  FLAGS_ACTOR_HEADER,
  registerAuditRoutes,
  type FlagsManagementEnv,
} from "./audit-routes.ts";

const SNAPSHOT = /^\/v1\/deployments\/[^/]+\/[^/]+\/snapshot$/u;
const CREDENTIALLESS_REJECTION = { error: CREDENTIALLESS_MESSAGE } as const;
/** REST's ETag, `"<revision>"`; anything else never matches. */
const ETAG = /^"(0|[1-9]\d*)"$/u;

export type FlagsEvaluationAppDependencies = {
  readonly store: FlagStore;
  readonly metrics?: FlagsMetrics;
  /** Records consumer snapshot fetches and evaluations; shared with management. */
  readonly usage?: FlagsUsageTracker;
  /** The process's shutdown drain; a draining listener reports itself unready. */
  readonly drain?: FlagsDrain;
};

export type FlagsAppDependencies = {
  readonly store: FlagStore;
  readonly auth: FlagsAuthConfig;
  /** Built operator client. Absent in tests and before `vite build`. */
  readonly clientRoot?: string;
  readonly metrics?: FlagsMetrics;
  /** Serves `usage`; the evaluation app records into the same one. */
  readonly usage?: FlagsUsageTracker;
  /** @default 7360 */
  readonly port?: number;
  readonly hostname?: string;
  /** Runs after the management listener drains. */
  readonly onShutdown?: () => Promise<void>;
  /** The process's shutdown drain, shared with the evaluation listener. */
  readonly drain?: FlagsDrain;
};

function deploymentId(catalog: string, stage: string): string {
  return `${catalog}/${stage}`;
}

function etag(revision: number): string {
  return `"${String(revision)}"`;
}

/** The revision an `If-None-Match` names, when it is one of our ETags. */
function knownRevisionOf(header: string | undefined): number | undefined {
  const match = header === undefined ? null : ETAG.exec(header);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

async function readBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new HTTPException(400, { message: "request body is not JSON" });
  }
}

function attachErrorHandler<E extends Env>(app: Hono<E>): void {
  app.onError((error, c) => {
    if (error instanceof HTTPException) {
      return c.json({ error: error.message }, error.status);
    }
    if (error instanceof ZodError) {
      return c.json({ error: "invalid request" }, 400);
    }
    reportConsoleError(error);
    console.error(
      JSON.stringify({
        level: "error",
        message: "flags request failed",
        service: "flags",
        error: error instanceof Error ? error.message : "unknown error",
      }),
    );
    return c.json({ error: "internal error" }, 500);
  });
}

/**
 * Snapshot and evaluate routes, on the handlers tRPC shares
 * (`evaluation.ts`). `usage` is passed only by the evaluation app.
 */
function registerEvaluationRoutes<E extends Env>(
  app: Hono<E>,
  store: FlagStore,
  usage?: FlagsUsageTracker,
): void {
  app.get("/v1/deployments/:catalog/:stage/snapshot", (c) => {
    const id = deploymentId(c.req.param("catalog"), c.req.param("stage"));
    const read = readSnapshot(
      store,
      id,
      knownRevisionOf(c.req.header("if-none-match")),
      usage,
    );
    switch (read.kind) {
      case "unknown-deployment": {
        return c.json({ error: "unknown deployment" }, 404);
      }
      case "not-modified": {
        c.header("ETag", etag(read.revision));
        return c.body(null, 304);
      }
      case "snapshot": {
        c.header("ETag", etag(read.revision));
        return c.json({
          deployment: read.deployment,
          revision: read.revision,
          flags: read.flags,
        });
      }
    }
  });

  app.post("/v1/evaluate", async (c) => {
    // The same input schema as tRPC's `evaluation.evaluate`.
    const body = FlagsEvaluateInputSchema.parse(await readBody(c.req.raw));
    const evaluated = readEvaluation(store, body, usage);
    switch (evaluated.kind) {
      case "unknown-deployment": {
        return c.json({ error: "unknown deployment" }, 404);
      }
      case "missing": {
        return c.json({ error: "FLAG_NOT_FOUND" }, 404);
      }
      case "type-mismatch":
      case "invalid": {
        return c.json({ error: evaluated.message }, 400);
      }
      case "value": {
        return c.json({ enabled: evaluated.value });
      }
    }
  });
}

/** Counts REST requests; tRPC procedures count themselves (`evaluation.ts`). */
function attachRequestMetrics<E extends Env>(
  app: Hono<E>,
  path: string,
  metrics: FlagsMetrics,
  surface: FlagsSurface,
): void {
  app.use(path, async (c, next) => {
    await next();
    if (c.req.path === "/trpc" || c.req.path.startsWith("/trpc/")) return;
    metrics.recordRequest(
      surface,
      "rest",
      classifyFlagsRoute(surface, c.req.path),
      c.res.status,
    );
  });
}

/**
 * Credentialless evaluation surface for the dedicated in-cluster port. Serves
 * health and readiness, snapshots, and boolean evaluation only, over REST (`/v1`) and tRPC
 * (`/trpc`: `evaluation.snapshot`, `evaluation.evaluate`); management routes,
 * static UI assets, and operator headers are not mounted here.
 */
export function createFlagsEvaluationApp({
  store,
  metrics = createFlagsMetrics(store),
  usage = createFlagsUsageTracker(),
  drain,
}: FlagsEvaluationAppDependencies) {
  const app = new Hono();
  attachErrorHandler(app);
  app.use("*", drainMiddleware(drain));
  attachRequestMetrics(app, "*", metrics, "evaluation");
  app.get("/healthz", (c) => c.text("ok"));
  // The kubelet's readiness probe: this listener is what consumers need, and
  // a draining process leaves the Service before it stops.
  app.get("/readyz", (c) =>
    drain?.draining() === true ? c.text("draining", 503) : c.text("ready", 200),
  );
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
      onError: ({ error }) => {
        if (error.code === "INTERNAL_SERVER_ERROR") {
          reportConsoleError(error.cause ?? error);
        }
      },
      createContext: () => ({
        evaluation: evaluationContext({
          store,
          request: c.req.raw,
          surface: "evaluation",
          metrics,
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
function createRestApi(
  store: FlagStore,
  usage: FlagsUsageTracker,
  metrics: FlagsMetrics,
): Hono<FlagsManagementEnv> {
  const app = new Hono<FlagsManagementEnv>();
  attachErrorHandler(app);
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

  app.get("/v1/deployments", (c) => c.json({ deployments: store.list() }));

  app.get("/v1/usage", (c) => c.json(usageView(usage, store)));

  app.get("/v1/diff", (c) => c.json(diffView(store)));

  app.get("/v1/deployments/:catalog/:stage", (c) => {
    const id = deploymentId(c.req.param("catalog"), c.req.param("stage"));
    const document = store.document(id);
    return document === undefined
      ? c.json({ error: "unknown deployment" }, 404)
      : c.json(document);
  });

  registerEvaluationRoutes(app, store);

  app.get("/v1/deployments/:catalog/:stage/flags/:key", (c) => {
    const id = deploymentId(c.req.param("catalog"), c.req.param("stage"));
    const found = store.flag(id, c.req.param("key"));
    if (found === undefined) {
      return c.json(
        store.revision(id) === undefined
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
    const result = store.apply(
      id,
      body.expectedRevision,
      body.flags,
      actorFor(c),
    );
    return result.ok
      ? c.json({ revision: result.revision })
      : writeFailure(c, result.failure);
  });

  app.post("/v1/deployments/:catalog/:stage/create-missing", async (c) => {
    const id = deploymentId(c.req.param("catalog"), c.req.param("stage"));
    const body = CreateMissingBodySchema.parse(await readBody(c.req.raw));
    const result = store.createMissing(id, body.flags, actorFor(c));
    return result.ok
      ? c.json({ revision: result.revision, created: result.created })
      : writeFailure(c, result.failure);
  });

  app.post("/v1/deployments/:catalog/:stage/retire", async (c) => {
    const id = deploymentId(c.req.param("catalog"), c.req.param("stage"));
    const body = RetireBodySchema.parse(await readBody(c.req.raw));
    const result = store.retire(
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
    return c.json({ revision: result.revision });
  });

  registerAuditRoutes(app, store);

  return app;
}

/**
 * The management listener on the console server kit: health, `/readyz`,
 * `/metrics`, request logs, identity, the tRPC management API at `/trpc` (with
 * the credentialless `evaluation.snapshot`), the operator client, and the `/v1`
 * REST API (management plus credentialless snapshot and evaluate for tooling).
 */
export function createFlagsServer(
  dependencies: FlagsAppDependencies,
): ConsoleServer {
  if (typeof dependencies.auth.trustedProxyAddresses !== "function") {
    parseTrustedProxyBlockList(dependencies.auth.trustedProxyAddresses);
  }
  const { store } = dependencies;
  const metrics = dependencies.metrics ?? createFlagsMetrics(store);
  const usage = dependencies.usage ?? createFlagsUsageTracker();
  const rest = createRestApi(store, usage, metrics);

  return createConsoleServer({
    name: "flags",
    errorReporting: {
      dsn: Bun.env["BUGSINK_DSN"],
      environment: Bun.env["ENVIRONMENT"] ?? "production",
      release: Bun.env["VERSION"],
    },
    port: dependencies.port ?? 7360,
    ...(dependencies.hostname === undefined
      ? {}
      : { hostname: dependencies.hostname }),
    identity: [flagsIdentity(dependencies.auth)],
    middleware: (app) => {
      app.use("*", drainMiddleware(dependencies.drain));
    },
    health: {
      ready: {
        serving: () => Promise.resolve(dependencies.drain?.draining() !== true),
      },
    },
    metrics: { registry: metrics.registry },
    trpc: {
      router: flagsRouter,
      createContext: (input) => ({
        ...input,
        store,
        usage,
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
    routes: (app: Hono<ConsoleEnv>) => {
      app.route("/", rest);
    },
    ...(dependencies.onShutdown === undefined
      ? {}
      : { onShutdown: dependencies.onShutdown }),
  });
}

function writeFailure(
  c: { json: (body: unknown, status?: number) => Response },
  failure:
    | {
        kind: "conflict";
        document: { revision: number; flags: readonly FlagValue[] };
      }
    | { kind: "unknown-deployment" }
    | { kind: "duplicate-key"; key: string }
    | { kind: "invalid-values"; issues: readonly FlagValueKeyIssue[] },
): Response {
  if (failure.kind === "invalid-values") {
    return c.json(
      { error: "invalid flag values", issues: failure.issues },
      400,
    );
  }
  if (failure.kind === "conflict") {
    return c.json(
      {
        error: "revision conflict",
        revision: failure.document.revision,
        flags: failure.document.flags,
      },
      409,
    );
  }
  return failure.kind === "duplicate-key"
    ? c.json({ error: `duplicate flag key: ${failure.key}` }, 400)
    : c.json({ error: "unknown deployment" }, 404);
}
