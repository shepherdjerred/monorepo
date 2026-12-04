import { Hono } from "hono";
import { serveStatic } from "@hono/bun";
import { secureHeaders } from "hono/secure-headers";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { DeliveryError } from "#domain/error.ts";
import { authenticate, requireScope } from "#infrastructure/auth.ts";
import { RetrySchema } from "#infrastructure/delivery.ts";
import type { Delivery } from "#infrastructure/delivery.ts";
import type { RuntimeConfig } from "#infrastructure/config.ts";
import { ApprovalV2InputSchema } from "#shared/model/approval-contract.ts";
import {
  ComposeVersionSetSchema,
  CreateDeploymentSchema,
  FinishDeploymentSchema,
  PublishBuildSchema,
  StageRequestSchema,
} from "#shared/contract.ts";
import type { Principal } from "#shared/contract.ts";
import { CreateDeploymentV2Schema } from "#shared/deployment-request-contract.ts";
import { ciIdentity } from "#infrastructure/qualification.ts";
import type { QualificationRequest } from "#infrastructure/qualification.ts";
import type { createRecoveryInspector } from "#infrastructure/recovery.ts";
import { registerWorkerRoutes } from "./worker-routes.ts";
import { failedRequest, isUniqueViolation } from "./request-failure.ts";
import { registerSelectionRoutes } from "./selection-routes.ts";
import { retryRequest } from "#infrastructure/selection/request.ts";
import {
  approvalById,
  deploymentDetailV2,
  deploymentViewById,
} from "#infrastructure/selection/views.ts";
import {
  activeEnvironmentIds,
  requireAdmitting,
} from "#infrastructure/delivery-selection.ts";
import type { WorkerRecoveryReaders } from "#infrastructure/worker-pool/recovery-observation.ts";
import { registerPlatformRoutes } from "./platform-routes.ts";
import { registerPlatformRecoveryRoutes } from "./platform-recovery-routes.ts";
import { registerContentRecoveryRoutes } from "./content-recovery-routes.ts";
import { registerClaimRoute } from "./claim-route.ts";
import { registerControlPlaneRoutes } from "./control-plane-routes.ts";
import { registerForumRoutes } from "./forum-routes.ts";
import { registerDefinitionRoutes } from "./registration-routes.ts";
import type { VerifyForumBundle } from "#infrastructure/forum/bundles.ts";
import type { InspectForumBaseline } from "#infrastructure/forum/baseline-settlement.ts";
import { settlesExistingStage } from "./stage-settlement.ts";
import { registerWorkerRecoveryRoutes } from "./worker-recovery-routes.ts";
import { registerMinecraftRecoveryRoutes } from "./minecraft-recovery-routes.ts";
import type { InspectMinecraftRecovery } from "#infrastructure/minecraft-recovery/inspector.ts";
import {
  createRetainableQualificationCounters,
  deliveryMetrics,
} from "./metrics.ts";
import { registerArtifactRoutes } from "./artifact-routes.ts";
import { registerQualificationRoutes } from "./qualification-routes.ts";
import { registerImageRefreshRoutes } from "./image-refresh/image-refresh-routes.ts";
import type { ImageRefreshRouteDependencies } from "./image-refresh/image-refresh-routes.ts";
import type { UpstreamFetch } from "#infrastructure/upstream-artifact.ts";
import type { RevisionCatalogReader } from "#infrastructure/acquisition/revision-catalog.ts";
import { registerOwnershipRoute } from "./ownership-route.ts";
import { registerRecoveryRoute } from "./recovery-route.ts";
import { registerHubRoutes, registerIntegrationRoutes } from "./hub-routes.ts";
import { registerEventsRoute } from "./events-route.ts";
import type { ChangeFeed } from "#infrastructure/change-feed/feed.ts";
import type { Enrichment } from "#infrastructure/enrichment/enrichment.ts";
import type { Drain } from "./drain.ts";
import { trackRequest, type RequestLoad } from "./request-load.ts";

type Options = {
  reportError?: (error: Error) => void;
  sourceRevision?: string;
  delivery: Delivery;
  config: RuntimeConfig;
  peerAddress: (request: Request) => string | null;
  ciOrigin: string;
  ciRepositoryId: number;
  /** The API's own Application readback; it also settles argo intents automatically. */
  inspectRecovery?: ReturnType<typeof createRecoveryInspector>;
  /** Independent readers that observe a pending worker recovery (D5, I2). */
  workerRecoveryReaders?: WorkerRecoveryReaders;
  inspectMinecraftRecovery?: InspectMinecraftRecovery;
  verifyForumBundle?: VerifyForumBundle;
  inspectForumBaseline?: InspectForumBaseline;
  upstreamFetch?: UpstreamFetch;
  /** Reviews an acquisition against the catalog at its own main revision. */
  revisionCatalog?: RevisionCatalogReader;
  changeFeed?: ChangeFeed;
  enrichment?: Enrichment;
  /** The process's shutdown drain; a draining API reports itself unready. */
  drain?: Drain;
  /** Counts requests in flight and logs slow ones, for the memory watch. */
  load?: RequestLoad;
  qualifyBuild: (
    input: QualificationRequest,
  ) => Promise<"pending" | "verified" | "failed">;
  imageRefresh?: ImageRefreshRouteDependencies;
  imageRefreshReady?: () => boolean | Promise<boolean>;
};
/**
 * A request that failed validation names each failing field path and rule,
 * never the submitted values, so a producer's 400 explains itself.
 */
export function invalidRequestMessage(error: z.ZodError | SyntaxError): string {
  if (error instanceof SyntaxError) return "Invalid request: malformed JSON";
  const issues = error.issues
    .slice(0, 5)
    .map((issue) => `${issue.path.join(".") || "(body)"}: ${issue.code}`);
  return `Invalid request: ${issues.join("; ")}`;
}

export function createApp(options: Options) {
  const app = new Hono<{
    Variables: { principal: Principal; requestId: string };
  }>();
  const clientRoot = `${import.meta.dir}/../../dist/client`;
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
      maxSize:
        c.req.path === "/api/v1/platform/plans" ||
        c.req.path === "/api/v1/catalog/reconcile" ||
        /^\/api\/v1\/platform-recovery\/[^/]+\/plan$/.test(c.req.path)
          ? 16 * 1024 * 1024
          : 1024 * 1024,
    })(c, next),
  );
  app.use(async (c, next) => {
    options.drain?.observe(c.req.raw);
    const requestId = crypto.randomUUID();
    c.set("requestId", requestId);
    c.header("x-request-id", requestId);
    await trackRequest(options.load, c.req.method, c.req.path, next);
  });
  let databaseReady = false;
  let readinessProbe: Promise<boolean> | null = null;
  async function probeDatabase(): Promise<boolean> {
    try {
      await options.delivery.database.$queryRaw`SELECT 1`;
      databaseReady = true;
      return true;
    } catch {
      return false;
    } finally {
      readinessProbe = null;
    }
  }
  async function ensureDatabaseReady(): Promise<boolean> {
    if (databaseReady) return true;
    readinessProbe ??= probeDatabase();
    return await readinessProbe;
  }
  app.get("/healthz", (c) => c.json({ status: "ok" }));
  const retainableQualifications = createRetainableQualificationCounters();
  app.get("/metrics", async (c) => {
    c.header("Content-Type", "text/plain; version=0.0.4; charset=utf-8");
    return c.body(
      await deliveryMetrics(options.delivery.database, {
        retainablePendingQualifications: retainableQualifications.snapshot(),
      }),
    );
  });
  app.get("/readyz", async (c) => {
    if (options.drain?.draining() === true)
      return c.json({ status: "draining" }, 503);
    return (await ensureDatabaseReady())
      ? c.json({ status: "ok" })
      : c.json({ status: "unavailable" }, 503);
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
      const resultOnly =
        /\/deployments\/[^/]+\/(?:cancel|finish|orphan|lease|handoff|successor|monitor\/observations|drift|attestations)$/.test(
          c.req.path,
        ) ||
        /^\/api\/v1\/dispatch\/[^/]+\/submitted$/.test(c.req.path) ||
        // Recovery opens, settles and closes while writes are paused (I4);
        // the ownership handover needs both paused writes and no pending one.
        /^\/api\/v1\/deployments\/[^/]+\/recovery-intents$/.test(c.req.path) ||
        /^\/api\/v1\/recovery-intents\/[^/]+\/(?:settle|abandon)$/.test(
          c.req.path,
        ) ||
        /\/worker-recovery(?:\/|$)/.test(c.req.path) ||
        /\/minecraft-recovery(?:\/|$)/.test(c.req.path) ||
        (/\/content-recovery(?:\/|$)/.test(c.req.path) &&
          !c.req.path.endsWith("/admit-repair")) ||
        (/\/platform-recovery(?:\/|$)/.test(c.req.path) &&
          !c.req.path.endsWith("/admit-apply")) ||
        /^\/api\/v1\/forum\/baselines\/[^/]+\/(?:submitted|complete|fail)$/.test(
          c.req.path,
        ) ||
        /^\/api\/v1\/platform\/plans$/.test(c.req.path) ||
        // Registering definitions has no effect on a running system (C3);
        // the cutover reconciles the catalog before writes resume.
        c.req.path === "/api/v1/catalog/reconcile" ||
        /^\/api\/v1\/environments\/[^/]+\/removed$/.test(c.req.path);
      const settlesStage = await settlesExistingStage(
        options.delivery,
        c.req.raw,
      );
      if (!resultOnly && !settlesStage)
        throw new DeliveryError("PAUSED", "Delivery mutations are paused");
    }
    await next();
  });
  // v2 admits by catalog lifecycle; the enable-list flag is no longer read.
  async function enabled(environmentId: string) {
    await requireAdmitting(options.delivery.database, environmentId);
  }
  const delivery = options.delivery;
  registerEventsRoute(app, options.changeFeed);
  registerHubRoutes(app, delivery.database);
  if (options.enrichment !== undefined)
    registerIntegrationRoutes(app, options.enrichment);
  registerOwnershipRoute(app, options);
  registerPlatformRecoveryRoutes(app, delivery, enabled);
  registerContentRecoveryRoutes(app, delivery, enabled);
  registerWorkerRecoveryRoutes(app, delivery, options.workerRecoveryReaders);
  registerMinecraftRecoveryRoutes(
    app,
    delivery,
    options.inspectMinecraftRecovery,
  );
  registerQualificationRoutes(app, delivery, options.qualifyBuild);
  registerImageRefreshRoutes(
    app,
    delivery,
    options.imageRefresh,
    options.imageRefreshReady,
  );
  registerArtifactRoutes(app, delivery, {
    repositoryId: options.ciRepositoryId,
    qualifyBuild: options.qualifyBuild,
    recordRetainableQualification: (outcome) => {
      retainableQualifications.record(outcome);
    },
    ...(options.upstreamFetch === undefined
      ? {}
      : { transport: options.upstreamFetch }),
    ...(options.revisionCatalog === undefined
      ? {}
      : { catalogAt: options.revisionCatalog }),
  });
  app.get("/api/v1/identity", (c) => c.json(c.get("principal")));
  app.get("/api/v1/overview", async (c) => c.json(await delivery.overview()));
  app.get("/api/v1/versions", async (c) =>
    c.json(await delivery.versions(c.req.query("serviceId"))),
  );
  app.get("/api/v1/versions/:id", async (c) =>
    c.json(await delivery.version(c.req.param("id"))),
  );
  app.get("/api/v1/deployments/:id", async (c) =>
    c.json(await deploymentDetailV2(delivery, c.req.param("id"))),
  );
  app.post("/api/v1/builds", async (c) => {
    requireScope(c.get("principal"), "publish");
    const input = PublishBuildSchema.parse(await c.req.json());
    return c.json(
      await delivery.publish(
        input,
        c.get("principal"),
        ciIdentity(input.ciUrl, options.ciOrigin, options.ciRepositoryId),
      ),
      201,
    );
  });
  app.post("/api/v1/versions", async (c) => {
    requireScope(c.get("principal"), "publish");
    return c.json(
      await delivery.compose(
        ComposeVersionSetSchema.parse(await c.req.json()),
        c.get("principal"),
      ),
      201,
    );
  });
  registerDefinitionRoutes(app, delivery);
  registerWorkerRoutes(app, { delivery, enabled });
  registerPlatformRoutes(app, { delivery, enabled });
  registerClaimRoute(app, delivery, enabled);
  registerSelectionRoutes(
    app,
    delivery,
    options.config.writesEnabled,
    options.inspectRecovery,
  );
  registerControlPlaneRoutes(app, delivery, enabled);
  registerForumRoutes(app, delivery, {
    ...(options.verifyForumBundle === undefined
      ? {}
      : { verifyBundle: options.verifyForumBundle }),
    ...(options.inspectForumBaseline === undefined
      ? {}
      : { inspectBaseline: options.inspectForumBaseline }),
  });
  app.post("/api/v1/deployments", async (c) => {
    const input = await authorizedDeploymentInput(c.get("principal"), () =>
      c.req.json(),
    );
    await enabled(input.environmentId);
    const created = await delivery.createDeployment(input, c.get("principal"));
    return c.json(await deploymentViewById(delivery.database, created.id), 201);
  });
  app.post("/api/v1/deployments/:id/approval", async (c) => {
    requireScope(c.get("principal"), "approve");
    const input = ApprovalV2InputSchema.parse(await c.req.json());
    const detail = await delivery.detail(c.req.param("id"));
    await enabled(detail.environment.id);
    await delivery.approve(detail.deployment.id, input, c.get("principal"));
    return c.json(await approvalById(delivery.database, detail.deployment.id));
  });
  app.post("/api/v1/deployments/:id/cancel", async (c) => {
    requireScope(c.get("principal"), "deploy");
    return c.json(await delivery.cancel(c.req.param("id"), c.get("principal")));
  });
  app.post("/api/v1/deployments/:id/retry", async (c) => {
    requireScope(c.get("principal"), "deploy");
    const input = RetrySchema.parse(await c.req.json());
    const detail = await delivery.detail(c.req.param("id"));
    await enabled(detail.environment.id);
    if (!["failed", "canceled"].includes(detail.deployment.status))
      throw new DeliveryError(
        "CONFLICT",
        "Only failed or canceled deployments can be retried",
      );
    return c.json(
      await delivery.createDeployment(
        { ...input, ...retryRequest(detail) },
        c.get("principal"),
      ),
      201,
    );
  });
  app.get("/api/v1/dispatch/pending", async (c) => {
    requireScope(c.get("principal"), "execute");
    if (!(await options.config.writesEnabled()))
      return c.json({ deployments: [] });
    const allowed = await activeEnvironmentIds(delivery.database);
    const pending = await delivery.pending();
    return c.json({
      deployments: pending.deployments.filter((entry) =>
        allowed.includes(entry.environmentId),
      ),
    });
  });
  app.get("/api/v1/dispatch/monitor", async (c) => {
    requireScope(c.get("principal"), "execute");
    return c.json(await delivery.monitor());
  });
  app.post("/api/v1/deployments/:id/orphan", async (c) => {
    requireScope(c.get("principal"), "execute");
    const input = z
      .object({
        workflowId: z.string().min(1),
        reason: z.string().min(1).max(4000),
        workflowStatus: z.enum([
          "COMPLETED",
          "FAILED",
          "CANCELED",
          "TERMINATED",
          "TIMED_OUT",
        ]),
      })
      .strict()
      .parse(await c.req.json());
    return c.json(
      await delivery.orphan(c.req.param("id"), input, c.get("principal")),
    );
  });
  app.post("/api/v1/reconcile", async (c) => {
    requireScope(c.get("principal"), "execute");
    const result = await delivery.reconcile(
      await activeEnvironmentIds(delivery.database),
      c.get("principal"),
    );
    const recoverySettled =
      options.inspectRecovery === undefined
        ? []
        : await delivery.settleAutomaticArgoIntents(options.inspectRecovery);
    return c.json({
      ...result,
      ...(recoverySettled.length === 0 ? {} : { recoverySettled }),
    });
  });
  app.post("/api/v1/dispatch/:id/submitted", async (c) => {
    requireScope(c.get("principal"), "execute");
    const input = z
      .object({ workflowId: z.string().min(1) })
      .strict()
      .parse(await c.req.json());
    return c.json(
      await delivery.submitted(c.req.param("id"), input.workflowId),
    );
  });
  app.post("/api/v1/deployments/:id/stages", async (c) => {
    requireScope(c.get("principal"), "execute");
    const input = StageRequestSchema.parse(await c.req.json());
    if (input.status === "running") {
      const detail = await delivery.detail(c.req.param("id"));
      await enabled(detail.environment.id);
    }
    return c.json(
      await delivery.stage(c.req.param("id"), input, c.get("principal")),
    );
  });
  app.post("/api/v1/deployments/:id/finish", async (c) => {
    requireScope(c.get("principal"), "execute");
    return c.json(
      await delivery.finish(
        c.req.param("id"),
        FinishDeploymentSchema.parse(await c.req.json()),
        c.get("principal"),
      ),
    );
  });
  registerRecoveryRoute(app, delivery, options.inspectRecovery);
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
    options.reportError?.(error);
    return failedRequest(c, error);
  });
  return app;
}

async function authorizedDeploymentInput(
  principal: Principal,
  read: () => Promise<unknown>,
) {
  if (!principal.scopes.includes("admin")) requireScope(principal, "deploy");
  const raw = await read();
  // Host-only worker adoption keeps its v1 request; every other kind is a
  // model request (4.12).
  if (
    z.object({ kind: z.string() }).loose().parse(raw).kind === "adopt-worker"
  ) {
    requireScope(principal, "admin");
    return CreateDeploymentSchema.parse(raw);
  }
  requireScope(principal, "deploy");
  return CreateDeploymentV2Schema.parse(raw);
}
