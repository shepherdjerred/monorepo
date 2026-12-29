import { Hono } from "hono";
import { serveStatic } from "@hono/bun";
import { secureHeaders } from "hono/secure-headers";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { traceRequest } from "@shepherdjerred/console-server";
import { DeliveryError } from "#domain/error.ts";
import { authenticate, requireScope } from "#infrastructure/auth.ts";
import type { Principal } from "#shared/contract.ts";
import {
  failedRequest,
  invalidRequestMessage,
  isTransientDatabaseFailure,
  isUniqueViolation,
} from "./request-failure.ts";
import { writableWhilePaused } from "./browser/write-pause.ts";
import { settlesExistingStage } from "./stage-settlement.ts";
import {
  createDeliveryMetricsScraper,
  createRetainableQualificationCounters,
  createTransientDatabaseFailureCounters,
} from "./metrics.ts";
import { createBrowserRouter } from "./browser/router.ts";
import { mountDeliveryTRPC } from "./browser/trpc.ts";
import {
  createRequestCounts,
  createTrpcProcedureCounts,
  requestRoutes,
} from "./request-counts.ts";
import { trackRequest } from "./request-load.ts";
import { registerReadinessRoute } from "./readiness.ts";
import {
  createServerHandlers,
  registerRestRoutes,
  type AppOptions,
} from "./handlers/server-handlers.ts";

const LARGE_BODY_TRPC_PROCEDURES = new Set([
  "platform.recordPlan",
  "catalog.reconcile",
  "platformRecovery.recordPlan",
  "artifacts.evaluateRetention",
]);

function needsLargeBodyLimit(path: string): boolean {
  if (
    path === "/api/v1/platform/plans" ||
    path === "/api/v1/catalog/reconcile" ||
    path === "/api/v1/artifacts/retention" ||
    /^\/api\/v1\/platform-recovery\/[^/]+\/plan$/.test(path)
  )
    return true;
  if (!path.startsWith("/trpc/")) return false;
  return path
    .slice("/trpc/".length)
    .split(",")
    .some((procedure) => LARGE_BODY_TRPC_PROCEDURES.has(procedure));
}

export function createApp(options: AppOptions) {
  const app = new Hono<{
    Variables: { principal: Principal; requestId: string };
  }>();
  const clientRoot =
    options.clientRoot ?? `${import.meta.dir}/../../dist/client`;
  app.use(secureHeaders());
  app.use((c, next) =>
    bodyLimit({
      onError: () =>
        c.json(
          {
            error: {
              code: "INVALID",
              message: "Request exceeds its bounded payload size",
              requestId: crypto.randomUUID(),
            },
          },
          413,
        ),
      maxSize: needsLargeBodyLimit(c.req.path) ? 16 * 1024 * 1024 : 1024 * 1024,
    })(c, next),
  );
  const requestCounts = createRequestCounts();
  const trpcCounts = createTrpcProcedureCounts();
  // Filled once the router is built below; read only after a request ends.
  const procedures = new Set<string>();
  app.use(async (c, next) => {
    options.drain?.observe(c.req.raw);
    const requestId = crypto.randomUUID();
    c.set("requestId", requestId);
    c.header("x-request-id", requestId);
    await traceRequest(
      c,
      {
        tracerName: "delivery",
        route: () => {
          const [route, ...batched] = requestRoutes(c, procedures);
          return route === undefined || batched.length > 0 ? "/trpc/*" : route;
        },
      },
      () => trackRequest(options.load, c.req.method, c.req.path, next),
    );
    for (const route of requestRoutes(c, procedures))
      requestCounts.record(c.req.method, route, c.res.status);
  });
  // Liveness stays process-only: a database outage must not restart the API.
  app.get("/healthz", (c) => c.json({ status: "ok" }));
  registerReadinessRoute(app, {
    ping: () => options.delivery.database.$queryRaw`SELECT 1`,
    drain: options.drain,
  });
  const retainableQualifications = createRetainableQualificationCounters();
  const transientDatabaseFailures = createTransientDatabaseFailureCounters();
  const scrapeMetrics = createDeliveryMetricsScraper(options.delivery.database);
  app.get("/metrics", async (c) => {
    c.header("Content-Type", "text/plain; version=0.0.4; charset=utf-8");
    return c.body(
      await scrapeMetrics({
        retainablePendingQualifications: retainableQualifications.snapshot(),
        transientDatabaseFailures: transientDatabaseFailures.snapshot(),
        requests: requestCounts.snapshot(),
        trpcProcedures: trpcCounts.snapshot(),
      }),
    );
  });
  app.use("/api/*", async (c, next) => {
    const principal = await authenticate(
      c.req.raw,
      options.peerAddress(c.req.raw),
      options.config,
    );
    c.set("principal", principal);
    if (c.req.method === "GET") {
      if (c.req.path !== "/api/v1/forum/bundles/qualified")
        requireScope(principal, "read");
    } else if (!(await options.config.writesEnabled())) {
      const resultOnly = writableWhilePaused(c.req.path);
      const settlesStage = await settlesExistingStage(
        options.delivery,
        c.req.raw,
      );
      if (!resultOnly && !settlesStage)
        throw new DeliveryError("PAUSED", "Delivery mutations are paused");
    }
    await next();
  });
  const handlers = createServerHandlers(options, (outcome) => {
    retainableQualifications.record(outcome);
  });
  const browserRouter = createBrowserRouter(handlers);
  for (const name of Object.keys(browserRouter._def.procedures))
    procedures.add(name);
  mountDeliveryTRPC(app, {
    router: browserRouter,
    config: options.config,
    peerAddress: options.peerAddress,
    ...(options.reportError === undefined
      ? {}
      : { reportError: options.reportError }),
    writable: async (restPath, allow) => {
      if (
        (await options.config.writesEnabled()) ||
        writableWhilePaused(restPath) ||
        (allow !== undefined && (await allow()))
      )
        return;
      throw new DeliveryError("PAUSED", "Delivery mutations are paused");
    },
    recordProcedure: (procedure, type, result) => {
      trpcCounts.record(procedure, type, result);
    },
    recordTransientDatabaseFailure: (reason) => {
      transientDatabaseFailures.record(reason);
    },
  });
  registerRestRoutes(app, handlers);
  app.all("/api/*", (c) =>
    c.json(
      {
        error: {
          code: "NOT_FOUND",
          message: "Unknown API route",
          requestId: c.get("requestId"),
        },
      },
      404,
    ),
  );
  app.use("/assets/*", serveStatic({ root: clientRoot }));
  app.get("*", serveStatic({ root: clientRoot, path: "index.html" }));
  app.onError((error, c) => {
    if (error instanceof z.ZodError || error instanceof SyntaxError)
      return c.json(
        {
          error: {
            code: "INVALID",
            message: invalidRequestMessage(error),
            requestId: c.get("requestId"),
          },
        },
        400,
      );
    if (error instanceof DeliveryError) {
      const statuses = {
        NOT_FOUND: 404,
        UNAUTHORIZED: 401,
        FORBIDDEN: 403,
        PAUSED: 503,
        UNAVAILABLE: 503,
        CONFLICT: 409,
        BUSY: 409,
        INVALID: 400,
        SOURCE_SUPERSEDED: 409,
        POLICY_MISMATCH: 409,
      } as const;
      return c.json(
        {
          error: {
            code: error.code,
            message: error.message,
            requestId: c.get("requestId"),
          },
        },
        statuses[error.code],
      );
    }
    // A concurrent duplicate, such as a second pending recovery intent for
    // one deployment, is a conflict the caller can act on, not a crash.
    if (isUniqueViolation(error))
      return c.json(
        {
          error: {
            code: "CONFLICT",
            message: "The request conflicts with an existing record",
            requestId: c.get("requestId"),
          },
        },
        409,
      );
    if (!isTransientDatabaseFailure(error)) options.reportError?.(error);
    return failedRequest(c, error, {
      recordTransientDatabaseFailure: (reason) => {
        transientDatabaseFailures.record(reason);
      },
    });
  });
  return app;
}
