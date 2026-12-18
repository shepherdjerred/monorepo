import { z } from "zod";
import { DeliveryError } from "#domain/error.ts";
import { activeEnvironmentIds } from "#infrastructure/delivery-selection.ts";
import type {
  ChangeFeed,
  FeedMessage,
} from "#infrastructure/change-feed/feed.ts";
import type { Enrichment } from "#infrastructure/enrichment/enrichment.ts";
import type { TargetRemoved } from "#infrastructure/execution/removal.ts";
import { activityPage } from "#infrastructure/hub/activity.ts";
import { commitStatus } from "#infrastructure/hub/commits.ts";
import {
  buildTrace,
  serviceExecutions,
  versionTrace,
} from "#infrastructure/hub/executions.ts";
import {
  buildPage,
  deploymentPage,
  environmentDetail,
} from "#infrastructure/hub/lists.ts";
import { servicePipeline } from "#infrastructure/hub/pipeline.ts";
import { searchDelivery } from "#infrastructure/hub/search.ts";
import {
  approvalQueue,
  deploymentDetailV2,
  environmentSelection,
} from "#infrastructure/selection/views.ts";
import type {
  ComposeVersionSet,
  PublishBuild,
  RequestControlPlaneUpgrade,
} from "#shared/contract.ts";
import {
  ActivityQuerySchema,
  BuildListQuerySchema,
  CommitListQuerySchema,
  DeploymentListQuerySchema,
  ExecutionQuerySchema,
} from "#shared/hub/hub-contract.ts";
import { HubSearchQuerySchema } from "#shared/hub/search-contract.ts";
import type { ChangeFeedEvent } from "#shared/hub/change-contract.ts";
import type { ApprovalV2Request } from "#shared/model/approval-contract.ts";
import type {
  ApproveTofuPlan,
  RetireServiceRequest,
} from "#shared/model/route-contract.ts";
import type { CreateDeploymentRequest } from "#shared/model/routes-client.ts";
import type { ServerHandlers } from "#server/handlers/server-handlers.ts";
import {
  artifactsRouter,
  catalogRouter,
  ownershipRouter,
  qualificationRouter,
  registrationsRouter,
} from "#server/trpc/artifacts-catalog-router.ts";
import {
  deploymentExecutionProcedures,
  dispatchRouter,
  driftRouter,
  monitorsRouter,
  removalsRouter,
} from "#server/trpc/execution-router.ts";
import {
  forumRouter,
  imageRefreshRouter,
} from "#server/trpc/forum-refresh-router.ts";
import { ById, Id, body, ofBody, rest, segment } from "#server/trpc/helpers.ts";
import {
  contentRecoveryRouter,
  platformRecoveryRouter,
  recoveryIntentRouter,
  workerRecoveryRouter,
} from "#server/trpc/recovery-router.ts";
import {
  platformRouter,
  workersRouter,
} from "#server/trpc/workers-platform-router.ts";
import { readProcedure, router, writeProcedure } from "./trpc.ts";

/** Live enrichment is optional; without it its reads are unknown routes. */
function requireEnrichment(enrichment: Enrichment | undefined) {
  if (enrichment === undefined)
    throw new DeliveryError("NOT_FOUND", "Unknown API route");
  return enrichment;
}

/**
 * Committed changes as they happen. The listener is attached before `ready`
 * is sent, so a browser that refetches on `ready` misses nothing; changes
 * made while it was disconnected are not replayed.
 */
async function* changeStream(
  feed: ChangeFeed | undefined,
  signal: AbortSignal | undefined,
): AsyncGenerator<ChangeFeedEvent> {
  const queue: FeedMessage[] = [];
  let wake: (() => void) | undefined;
  const unsubscribe =
    feed?.subscribe((message) => {
      queue.push(message);
      wake?.();
    }) ??
    (() => {
      // A feed-less app (tests without PostgreSQL LISTEN) only pings.
    });
  const onAbort = () => wake?.();
  signal?.addEventListener("abort", onAbort);
  try {
    yield { type: "ready" };
    for (;;) {
      if (signal?.aborted === true) return;
      const message = queue.shift();
      if (message === undefined) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        wake = undefined;
      } else if (message.type === "resync") yield { type: "resync" };
      else yield { type: "change", change: message.change };
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    unsubscribe();
  }
}

/**
 * Delivery's complete typed tRPC surface beside the `/api/v1` REST routes
 * (serve-both during Delivery-A2). Every procedure calls the exact same
 * handler as its REST twin (named in its comment), with identical auth,
 * scope, write-pause and error-code semantics.
 */
export function createBrowserRouter(deps: ServerHandlers) {
  const { delivery, actions, readers } = deps;
  const database = delivery.database;
  return router({
    /** `GET /identity` */
    identity: readProcedure.query(({ ctx }) => ctx.principal),
    /** `GET /overview` */
    overview: readProcedure.query(() => delivery.overview()),
    hub: router({
      /** `GET /hub` */
      overview: readProcedure.query(() => readers.overview()),
      /** `GET /hub/grid` */
      grid: readProcedure.query(() => readers.grid()),
      /** `GET /search` */
      search: readProcedure
        .input(HubSearchQuerySchema)
        .query(({ input }) => searchDelivery(database, input.q, input.limit)),
    }),
    commits: router({
      /** `GET /commits` */
      list: readProcedure
        .input(CommitListQuerySchema)
        .query(({ input }) => readers.commits(input)),
      /** `GET /commits/:sha` */
      detail: readProcedure
        .input(z.object({ sha: Id }))
        .query(({ input }) => commitStatus(database, input.sha)),
    }),
    service: router({
      /** `GET /services/:id/pipeline` */
      pipeline: readProcedure
        .input(z.object({ serviceId: Id }))
        .query(async ({ input }) =>
          servicePipeline(
            database,
            input.serviceId,
            await activeEnvironmentIds(database),
          ),
        ),
      /** `GET /services/:id/executions` */
      executions: readProcedure
        .input(ExecutionQuerySchema.extend({ serviceId: Id }))
        .query(({ input }) =>
          serviceExecutions(database, input.serviceId, input.cursor),
        ),
      /** `POST /services/:id/retire` */
      retire: writeProcedure
        .input(z.object({ id: Id, body: body<RetireServiceRequest>() }))
        .mutation(async ({ ctx, input }) => {
          await ctx.writable(`/api/v1/services/${segment(input.id)}/retire`);
          return deps.registrations.retireService(
            ctx.principal,
            input.id,
            ofBody(input.body),
          );
        }),
    }),
    trace: router({
      /** `GET /builds/:id` */
      build: readProcedure
        .input(z.object({ buildId: Id }))
        .query(({ input }) => buildTrace(database, input.buildId)),
      /** `GET /versions/:id/trace` */
      version: readProcedure
        .input(z.object({ versionSetId: Id }))
        .query(({ input }) => versionTrace(database, input.versionSetId)),
    }),
    integration: router({
      /** `GET /builds/:id/ci` */
      ci: readProcedure
        .input(z.object({ buildId: Id }))
        .query(({ input }) =>
          requireEnrichment(deps.enrichment).ci(input.buildId),
        ),
      /** `GET /builds/:id/source` */
      source: readProcedure
        .input(z.object({ buildId: Id }))
        .query(({ input }) =>
          requireEnrichment(deps.enrichment).source(input.buildId),
        ),
      /** `GET /environments/:id/runtime` */
      runtime: readProcedure
        .input(z.object({ environmentId: Id }))
        .query(({ input }) =>
          requireEnrichment(deps.enrichment).runtime(input.environmentId),
        ),
    }),
    deployment: router({
      /** `GET /deployments/:id` */
      detail: readProcedure
        .input(ById)
        .query(({ input }) => deploymentDetailV2(delivery, input.id)),
      /** `POST /deployments` */
      request: writeProcedure
        .input(body<CreateDeploymentRequest>())
        .mutation(async ({ ctx, input }) => {
          await ctx.writable("/api/v1/deployments");
          return actions.requestDeployment(ctx.principal, ofBody(input));
        }),
      /** `POST /deployments/:id/approval` */
      approve: writeProcedure
        .input(z.object({ id: Id, body: body<ApprovalV2Request>() }))
        .mutation(async ({ ctx, input }) => {
          await ctx.writable(rest.deployment(input.id, "approval"));
          return actions.approve(ctx.principal, input.id, ofBody(input.body));
        }),
      /** `POST /deployments/:id/plan-approval` */
      approvePlan: writeProcedure
        .input(z.object({ id: Id, body: body<ApproveTofuPlan>() }))
        .mutation(async ({ ctx, input }) => {
          await ctx.writable(rest.deployment(input.id, "plan-approval"));
          return actions.approvePlan(
            ctx.principal,
            input.id,
            ofBody(input.body),
          );
        }),
      /** `POST /deployments/:id/cancel` */
      cancel: writeProcedure.input(ById).mutation(async ({ ctx, input }) => {
        await ctx.writable(rest.deployment(input.id, "cancel"));
        return actions.cancel(ctx.principal, input.id);
      }),
      /** `POST /deployments/:id/retry` */
      retry: writeProcedure
        .input(
          z.object({
            id: Id,
            body: body<{ requestId: string; expectedGeneration: number }>(),
          }),
        )
        .mutation(async ({ ctx, input }) => {
          await ctx.writable(rest.deployment(input.id, "retry"));
          return actions.retry(ctx.principal, input.id, ofBody(input.body));
        }),
      ...deploymentExecutionProcedures({
        delivery,
        execution: deps.execution,
        claim: deps.claim,
        selection: deps.selection,
      }),
    }),
    deployments: router({
      /** `GET /deployments` */
      list: readProcedure
        .input(DeploymentListQuerySchema)
        .query(({ input }) => deploymentPage(database, input)),
    }),
    approvals: router({
      /** `GET /approvals` */
      list: readProcedure.query(() => approvalQueue(database)),
    }),
    activity: router({
      /** `GET /activity` */
      list: readProcedure
        .input(ActivityQuerySchema)
        .query(({ input }) => activityPage(database, input)),
    }),
    builds: router({
      /** `GET /builds` */
      list: readProcedure
        .input(BuildListQuerySchema)
        .query(({ input }) => buildPage(database, input)),
      /** `POST /builds` */
      publish: writeProcedure
        .input(body<PublishBuild>())
        .mutation(async ({ ctx, input }) => {
          await ctx.writable("/api/v1/builds");
          return deps.execution.publishBuild(ctx.principal, ofBody(input));
        }),
    }),
    environment: router({
      /** `GET /environments/:id` */
      detail: readProcedure
        .input(ById)
        .query(({ input }) => environmentDetail(database, input.id)),
      /** `GET /environments/:id/selection` */
      selection: readProcedure
        .input(ById)
        .query(({ input }) => environmentSelection(database, input.id)),
      /** `GET /environments/:id/monitor` */
      monitor: readProcedure
        .input(ById)
        .query(({ input }) => delivery.monitorStatus(input.id)),
      /** `GET /environments/:id/rollback-candidates` */
      rollbackCandidates: readProcedure
        .input(ById)
        .query(({ ctx, input }) =>
          actions.rollbackCandidates(ctx.principal, input.id),
        ),
      /** `POST /environments/:id/removed` */
      recordRemoved: writeProcedure
        .input(z.object({ id: Id, body: body<TargetRemoved>() }))
        .mutation(async ({ ctx, input }) => {
          await ctx.writable(rest.environment(input.id, "removed"));
          return deps.selection.recordTargetRemoved(
            ctx.principal,
            input.id,
            ofBody(input.body),
          );
        }),
      /** `POST /environments/:id/control-plane` */
      requestControlPlaneUpgrade: writeProcedure
        .input(z.object({ id: Id, body: body<RequestControlPlaneUpgrade>() }))
        .mutation(async ({ ctx, input }) => {
          await ctx.writable(rest.environment(input.id, "control-plane"));
          return deps.controlPlane(ctx.principal, input.id, ofBody(input.body));
        }),
    }),
    workers: workersRouter(deps.workers, actions),
    recoveryIntent: recoveryIntentRouter({
      delivery,
      selection: deps.selection,
      recovery: deps.recovery,
    }),
    versions: router({
      /** `GET /versions?serviceId=` */
      list: readProcedure
        .input(z.object({ serviceId: Id.optional() }))
        .query(({ input }) => delivery.versions(input.serviceId)),
      /** `GET /versions/:id` */
      detail: readProcedure
        .input(ById)
        .query(({ input }) => delivery.version(input.id)),
      /** `POST /versions` */
      compose: writeProcedure
        .input(body<ComposeVersionSet>())
        .mutation(async ({ ctx, input }) => {
          await ctx.writable("/api/v1/versions");
          return deps.execution.composeVersion(ctx.principal, ofBody(input));
        }),
    }),
    platform: platformRouter(deps.platform, actions),
    platformRecovery: platformRecoveryRouter(deps.platformRecovery),
    workerRecovery: workerRecoveryRouter(deps.workerRecovery),
    contentRecovery: contentRecoveryRouter(deps.contentRecovery),
    artifacts: artifactsRouter(deps.artifacts),
    registrations: registrationsRouter(deps.registrations),
    catalog: catalogRouter(deps.registrations),
    dispatch: dispatchRouter(deps.execution),
    monitors: monitorsRouter(deps.selection),
    drift: driftRouter(deps.selection),
    removals: removalsRouter(deps.selection),
    qualification: qualificationRouter(deps.qualification),
    ownership: ownershipRouter(deps.ownership),
    forum: forumRouter(deps.forum),
    imageRefresh: imageRefreshRouter(deps.imageRefresh),
    events: router({
      /** `GET /events` (Server-Sent Events) */
      changes: readProcedure.subscription(({ signal }) =>
        changeStream(deps.changeFeed, signal),
      ),
    }),
  });
}

export type DeliveryRouter = ReturnType<typeof createBrowserRouter>;
