import { z } from "zod";
import { DeliveryError } from "#domain/error.ts";
import type { Delivery } from "#infrastructure/delivery.ts";
import { activeEnvironmentIds } from "#infrastructure/delivery-selection.ts";
import type {
  ChangeFeed,
  FeedMessage,
} from "#infrastructure/change-feed/feed.ts";
import type { Enrichment } from "#infrastructure/enrichment/enrichment.ts";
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
import {
  approvalQueue,
  deploymentDetailV2,
  environmentSelection,
} from "#infrastructure/selection/views.ts";
import type {
  ApprovePlatformRecoveryPlan,
  CreatePlatformDeployment,
  RetireWorkerVersion,
} from "#shared/contract.ts";
import {
  ActivityQuerySchema,
  BuildListQuerySchema,
  CommitListQuerySchema,
  DeploymentListQuerySchema,
  ExecutionQuerySchema,
} from "#shared/hub/hub-contract.ts";
import type { ChangeFeedEvent } from "#shared/hub/change-contract.ts";
import type { ApprovalV2Request } from "#shared/model/approval-contract.ts";
import type { ApproveTofuPlan } from "#shared/model/route-contract.ts";
import type { CreateDeploymentRequest } from "#shared/model/routes-client.ts";
import type { HubReaders } from "#server/hub-routes.ts";
import type { ReleaseActions } from "./release-actions.ts";
import { readProcedure, router, writeProcedure } from "./trpc.ts";

const Id = z.string().min(1);
const ById = z.object({ id: Id });

/**
 * A request body exactly as the REST route receives it. Its handler validates
 * it, as REST's does, so both refuse the same bodies with the same message;
 * the type is what callers write.
 */
const body = <T>() => z.custom<T>();

const segment = (value: string) => encodeURIComponent(value);

/** The REST twin of each write, which the pause rule reads. */
const rest = {
  deployment: (id: string, action: string) =>
    `/api/v1/deployments/${segment(id)}/${action}`,
};

export type BrowserRouterDeps = {
  readonly delivery: Delivery;
  readonly actions: ReleaseActions;
  readonly readers: HubReaders;
  readonly enrichment?: Enrichment;
  readonly changeFeed?: ChangeFeed;
};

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
 * Everything the browser reads and does, beside the REST routes it replaces.
 * Each procedure calls the same handler as its REST twin (named in its
 * comment) and answers with the same JSON; the browser checks each answer
 * against the schema it read the REST answer with.
 */
export function createBrowserRouter(deps: BrowserRouterDeps) {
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
          return actions.requestDeployment(ctx.principal, () =>
            Promise.resolve(input),
          );
        }),
      /** `POST /deployments/:id/approval` */
      approve: writeProcedure
        .input(z.object({ id: Id, body: body<ApprovalV2Request>() }))
        .mutation(async ({ ctx, input }) => {
          await ctx.writable(rest.deployment(input.id, "approval"));
          return actions.approve(ctx.principal, input.id, () =>
            Promise.resolve(input.body),
          );
        }),
      /** `POST /deployments/:id/plan-approval` */
      approvePlan: writeProcedure
        .input(z.object({ id: Id, body: body<ApproveTofuPlan>() }))
        .mutation(async ({ ctx, input }) => {
          await ctx.writable(rest.deployment(input.id, "plan-approval"));
          return actions.approvePlan(ctx.principal, input.id, () =>
            Promise.resolve(input.body),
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
          return actions.retry(ctx.principal, input.id, () =>
            Promise.resolve(input.body),
          );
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
    }),
    workers: router({
      /** `GET /environments/:id/workers` */
      list: readProcedure
        .input(z.object({ environmentId: Id }))
        .query(({ ctx, input }) =>
          delivery.workers(input.environmentId, ctx.principal),
        ),
      /** `POST /workers/:id/retire` */
      retire: writeProcedure
        .input(z.object({ id: Id, body: body<RetireWorkerVersion>() }))
        .mutation(async ({ ctx, input }) => {
          await ctx.writable(`/api/v1/workers/${segment(input.id)}/retire`);
          return actions.retireWorker(ctx.principal, input.id, () =>
            Promise.resolve(input.body),
          );
        }),
    }),
    recoveryIntent: router({
      /** `GET /recovery-intents/:id` */
      detail: readProcedure
        .input(ById)
        .query(({ input }) => delivery.recoveryIntent(input.id)),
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
    }),
    platform: router({
      /** `POST /platform/deployments` */
      request: writeProcedure
        .input(body<CreatePlatformDeployment>())
        .mutation(async ({ ctx, input }) => {
          await ctx.writable("/api/v1/platform/deployments");
          return actions.requestPlatformDeployment(ctx.principal, () =>
            Promise.resolve(input),
          );
        }),
    }),
    platformRecovery: router({
      /** `POST /platform-recovery/:id/approve` */
      decide: writeProcedure
        .input(z.object({ id: Id, body: body<ApprovePlatformRecoveryPlan>() }))
        .mutation(async ({ ctx, input }) => {
          await ctx.writable(
            `/api/v1/platform-recovery/${segment(input.id)}/approve`,
          );
          return actions.decidePlatformRecoveryPlan(
            ctx.principal,
            input.id,
            () => Promise.resolve(input.body),
          );
        }),
    }),
    events: router({
      /** `GET /events` (Server-Sent Events) */
      changes: readProcedure.subscription(({ signal }) =>
        changeStream(deps.changeFeed, signal),
      ),
    }),
  });
}

export type DeliveryRouter = ReturnType<typeof createBrowserRouter>;
