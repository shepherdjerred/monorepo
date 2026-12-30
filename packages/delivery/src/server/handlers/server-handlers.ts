import type { Context, Hono } from "hono";
import type { Delivery } from "#infrastructure/delivery.ts";
import type { RuntimeConfig } from "#infrastructure/config.ts";
import type { Principal } from "#shared/contract.ts";
import type { QualificationRequest } from "#infrastructure/qualification.ts";
import type { createRecoveryInspector } from "#infrastructure/recovery.ts";
import { deploymentDetailV2 } from "#infrastructure/selection/views.ts";
import { requireAdmitting } from "#infrastructure/delivery-selection.ts";
import type { WorkerRecoveryReaders } from "#infrastructure/worker-pool/recovery-observation.ts";
import type { VerifyForumBundle } from "#infrastructure/forum/bundles.ts";
import type { InspectForumBaseline } from "#infrastructure/forum/baseline-settlement.ts";
import type { UpstreamFetch } from "#infrastructure/upstream-artifact.ts";
import type { RevisionCatalogReader } from "#infrastructure/acquisition/revision-catalog.ts";
import type { MainCatalogReader } from "#infrastructure/catalog/main-reader.ts";
import type { ChangeFeed } from "#infrastructure/change-feed/feed.ts";
import type { Enrichment } from "#infrastructure/enrichment/enrichment.ts";
import type { Drain } from "#server/drain.ts";
import type { RequestLoad } from "#server/request-load.ts";
import type { RetainableQualificationOutcome } from "./runtime-metrics.ts";
import { releaseActions } from "#server/browser/release-actions.ts";
import {
  createHubReaders,
  registerHubRoutes,
  registerIntegrationRoutes,
} from "#server/hub-routes.ts";
import { registerEventsRoute } from "#server/events-route.ts";
import { createExecutionHandlers } from "./execution-handlers.ts";
import {
  createClaimHandlers,
  registerClaimRoute,
} from "#server/claim-route.ts";
import {
  createArtifactHandlers,
  registerArtifactRoutes,
} from "#server/artifact-routes.ts";
import {
  createRegistrationHandlers,
  registerDefinitionRoutes,
} from "#server/registration-routes.ts";
import {
  createSelectionHandlers,
  registerSelectionRoutes,
} from "#server/selection-routes.ts";
import {
  createRecoveryHandlers,
  registerRecoveryRoute,
} from "#server/recovery-route.ts";
import {
  createQualificationHandlers,
  registerQualificationRoutes,
} from "#server/qualification-routes.ts";
import {
  createWorkerHandlers,
  registerWorkerRoutes,
} from "#server/worker-routes.ts";
import {
  createWorkerRecoveryHandlers,
  registerWorkerRecoveryRoutes,
} from "#server/worker-recovery-routes.ts";
import {
  createPlatformHandlers,
  registerPlatformRoutes,
} from "#server/platform-routes.ts";
import {
  createControlPlaneHandler,
  registerControlPlaneRoutes,
} from "#server/control-plane-routes.ts";
import {
  createPlatformRecoveryHandlers,
  registerPlatformRecoveryRoutes,
} from "#server/platform-recovery-routes.ts";
import {
  createContentRecoveryHandlers,
  registerContentRecoveryRoutes,
} from "#server/content-recovery-routes.ts";
import {
  createForumHandlers,
  registerForumRoutes,
} from "#server/forum-routes.ts";
import {
  createOwnershipHandler,
  registerOwnershipRoute,
} from "#server/ownership-route.ts";
import { resolveServiceSummary } from "#infrastructure/hub/views.ts";
import { MentionsLimitQuerySchema } from "@shepherdjerred/ops-clients/mentions/index.ts";
import { readDeliveryPipelineMentions } from "@shepherdjerred/ops-clients/mentions/delivery.ts";

export type AppOptions = {
  /** Built browser client directory; defaults to this package's `dist/client`. */
  clientRoot?: string;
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
  verifyForumBundle?: VerifyForumBundle;
  inspectForumBaseline?: InspectForumBaseline;
  upstreamFetch?: UpstreamFetch;
  /** Reviews an acquisition against the catalog at its own main revision. */
  revisionCatalog?: RevisionCatalogReader;
  /** Loads and verifies the catalog document at a main push commit for reconcile-main. */
  mainCatalogReader?: MainCatalogReader;
  changeFeed?: ChangeFeed;
  enrichment?: Enrichment;
  /** The process's shutdown drain; a draining API reports itself unready. */
  drain?: Drain;
  /** Ends the open change streams, which would otherwise hold the listener open. */
  streamsEnd?: AbortSignal;
  /** Counts requests in flight and logs slow ones, for the memory watch. */
  load?: RequestLoad;
  errorsApiUrl?: string | undefined;
  trackerApiUrl?: string | undefined;
  incidentsApiUrl?: string | undefined;
  qualifyBuild: (
    input: QualificationRequest,
  ) => Promise<"pending" | "verified" | "failed">;
};

export function createServerHandlers(
  options: AppOptions,
  recordRetainableQualification: (
    outcome: RetainableQualificationOutcome,
  ) => void,
) {
  const { delivery } = options;
  // v2 admits by catalog lifecycle; the enable-list flag is no longer read.
  async function enabled(environmentId: string) {
    await requireAdmitting(delivery.database, environmentId);
  }
  const actions = releaseActions({ delivery, enabled });
  const readers = createHubReaders(delivery.database);
  const execution = createExecutionHandlers({
    delivery,
    ciOrigin: options.ciOrigin,
    ciRepositoryId: options.ciRepositoryId,
    writesEnabled: options.config.writesEnabled,
    enabled,
    ...(options.inspectRecovery
      ? { inspectRecovery: options.inspectRecovery }
      : {}),
    ...(options.errorsApiUrl === undefined
      ? {}
      : { errorsApiUrl: options.errorsApiUrl }),
  });
  return {
    delivery,
    actions,
    readers,
    execution,
    claim: createClaimHandlers(delivery, enabled),
    artifacts: createArtifactHandlers(delivery, {
      repositoryId: options.ciRepositoryId,
      qualifyBuild: options.qualifyBuild,
      recordRetainableQualification,
      transport: options.upstreamFetch,
      catalogAt: options.revisionCatalog,
    }),
    registrations: createRegistrationHandlers(
      delivery,
      options.mainCatalogReader,
    ),
    selection: createSelectionHandlers({
      delivery,
      actions,
      writesEnabled: options.config.writesEnabled,
      ...(options.inspectRecovery
        ? { inspectRecovery: options.inspectRecovery }
        : {}),
    }),
    recovery: createRecoveryHandlers(delivery, options.inspectRecovery),
    qualification: createQualificationHandlers(delivery, options.qualifyBuild),
    workers: createWorkerHandlers({ delivery, enabled, actions }),
    workerRecovery: createWorkerRecoveryHandlers(
      delivery,
      options.workerRecoveryReaders,
    ),
    platform: createPlatformHandlers(delivery, actions),
    controlPlane: createControlPlaneHandler(delivery, enabled),
    platformRecovery: createPlatformRecoveryHandlers(
      delivery,
      enabled,
      actions,
    ),
    contentRecovery: createContentRecoveryHandlers(delivery, enabled),
    forum: createForumHandlers(delivery, {
      ...(options.verifyForumBundle
        ? { verifyBundle: options.verifyForumBundle }
        : {}),
      ...(options.inspectForumBaseline
        ? { inspectBaseline: options.inspectForumBaseline }
        : {}),
    }),
    ownership: createOwnershipHandler(options),
    pipelineMentions: async (serviceId: string, limit: number) => {
      await resolveServiceSummary(delivery.database, serviceId);
      return readDeliveryPipelineMentions(delivery.database, serviceId, {
        trackerApiUrl: options.trackerApiUrl,
        incidentsApiUrl: options.incidentsApiUrl,
        limit,
      });
    },
    ...(options.enrichment ? { enrichment: options.enrichment } : {}),
    ...(options.changeFeed ? { changeFeed: options.changeFeed } : {}),
    streamsEnd: options.streamsEnd ?? new AbortController().signal,
  };
}
export type ServerHandlers = ReturnType<typeof createServerHandlers>;

type AppEnv = { Variables: { principal: Principal; requestId: string } };
type App = Hono<AppEnv>;

/** Registers the full `/api/v1/*` REST surface beside `/trpc` (serve-both). */
export function registerRestRoutes(app: App, handlers: ServerHandlers) {
  const { delivery, actions, execution } = handlers;
  const get = <P extends string>(
    path: P,
    fn: (c: Context<AppEnv, P>) => unknown,
  ) => app.get(path, async (c) => c.json(await fn(c)));
  const post = <P extends string>(
    path: P,
    fn: (c: Context<AppEnv, P>, body: () => Promise<unknown>) => unknown,
    status: 200 | 201 = 200,
  ) =>
    app.post(path, async (c) =>
      c.json(await fn(c, () => c.req.json()), status),
    );
  registerEventsRoute(app, handlers.changeFeed, handlers.streamsEnd);
  registerHubRoutes(app, delivery.database, handlers.readers);
  get("/api/pipelines/:id/mentions", (c) =>
    handlers.pipelineMentions(
      c.req.param("id"),
      MentionsLimitQuerySchema.parse(c.req.query()).limit,
    ),
  );
  if (handlers.enrichment !== undefined)
    registerIntegrationRoutes(app, handlers.enrichment);
  registerOwnershipRoute(app, handlers.ownership);
  registerPlatformRecoveryRoutes(app, handlers.platformRecovery);
  registerContentRecoveryRoutes(app, handlers.contentRecovery);
  registerWorkerRecoveryRoutes(app, handlers.workerRecovery);
  registerQualificationRoutes(app, handlers.qualification);
  registerArtifactRoutes(app, handlers.artifacts);
  get("/api/v1/identity", (c) => c.get("principal"));
  get("/api/v1/overview", () => delivery.overview());
  get("/api/v1/versions", (c) => delivery.versions(c.req.query("serviceId")));
  get("/api/v1/versions/:id", (c) => delivery.version(c.req.param("id")));
  get("/api/v1/deployments/:id", (c) =>
    deploymentDetailV2(delivery, c.req.param("id")),
  );
  post(
    "/api/v1/builds",
    (c, b) => execution.publishBuild(c.get("principal"), b),
    201,
  );
  post(
    "/api/v1/versions",
    (c, b) => execution.composeVersion(c.get("principal"), b),
    201,
  );
  registerDefinitionRoutes(app, handlers.registrations);
  registerWorkerRoutes(app, handlers.workers);
  registerPlatformRoutes(app, handlers.platform);
  registerClaimRoute(app, handlers.claim);
  registerSelectionRoutes(app, handlers.selection);
  registerControlPlaneRoutes(app, handlers.controlPlane);
  registerForumRoutes(app, handlers.forum);
  post(
    "/api/v1/deployments",
    (c, b) => actions.requestDeployment(c.get("principal"), b),
    201,
  );
  post("/api/v1/deployments/:id/approval", (c, b) =>
    actions.approve(c.get("principal"), c.req.param("id"), b),
  );
  post("/api/v1/deployments/:id/cancel", (c) =>
    actions.cancel(c.get("principal"), c.req.param("id")),
  );
  post(
    "/api/v1/deployments/:id/retry",
    (c, b) => actions.retry(c.get("principal"), c.req.param("id"), b),
    201,
  );
  get("/api/v1/dispatch/pending", (c) =>
    execution.pendingDispatch(c.get("principal")),
  );
  get("/api/v1/dispatch/monitor", (c) =>
    execution.monitorDispatch(c.get("principal")),
  );
  post("/api/v1/deployments/:id/orphan", (c, b) =>
    execution.orphanDeployment(c.get("principal"), c.req.param("id"), b),
  );
  post("/api/v1/reconcile", (c) => execution.reconcile(c.get("principal")));
  post("/api/v1/dispatch/:id/submitted", (c, b) =>
    execution.submittedDispatch(c.get("principal"), c.req.param("id"), b),
  );
  post("/api/v1/deployments/:id/stages", (c, b) =>
    execution.recordStage(c.get("principal"), c.req.param("id"), b),
  );
  post("/api/v1/deployments/:id/finish", (c, b) =>
    execution.finishDeployment(c.get("principal"), c.req.param("id"), b),
  );
  registerRecoveryRoute(app, handlers.recovery);
}
