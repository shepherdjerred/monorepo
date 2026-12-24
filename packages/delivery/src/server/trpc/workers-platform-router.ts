import { z } from "zod";
import type { Delivery } from "#infrastructure/delivery.ts";
import type { TargetRemoved } from "#infrastructure/execution/removal.ts";
import { environmentDetail } from "#infrastructure/hub/lists.ts";
import { environmentSelection } from "#infrastructure/selection/views.ts";
import type {
  AutoRetireWorkerSchema,
  AutoRetireWorkersBatchSchema,
} from "#infrastructure/worker-pool/auto-retirement.ts";
import type {
  CreatePlatformDeployment,
  RecordTofuPlan,
  RegisterWorkerVersion,
  RequestControlPlaneUpgrade,
  RetireWorkerVersion,
} from "#shared/contract.ts";
import type { ReleaseActions } from "#server/browser/release-actions.ts";
import type { ControlPlaneHandler } from "#server/control-plane-routes.ts";
import type { PlatformHandlers } from "#server/platform-routes.ts";
import type { SelectionHandlers } from "#server/selection-routes.ts";
import type { WorkerHandlers } from "#server/worker-routes.ts";
import { readProcedure, router, writeProcedure } from "#server/browser/trpc.ts";
import { ById, Id, body, ofBody, rest, segment } from "./helpers.ts";

export function environmentRouter(deps: {
  readonly delivery: Delivery;
  readonly actions: ReleaseActions;
  readonly selection: SelectionHandlers;
  readonly controlPlane: ControlPlaneHandler;
}) {
  const { delivery, actions } = deps;
  const database = delivery.database;
  return router({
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
  });
}

export function workersRouter(
  handlers: WorkerHandlers,
  actions: ReleaseActions,
) {
  return router({
    /** `GET /environments/:id/workers` */
    list: readProcedure
      .input(z.object({ environmentId: Id }))
      .query(({ ctx, input }) =>
        handlers.list(ctx.principal, input.environmentId),
      ),
    /** `POST /workers` */
    register: writeProcedure
      .input(body<RegisterWorkerVersion>())
      .mutation(async ({ ctx, input }) => {
        await ctx.writable("/api/v1/workers");
        return handlers.register(ctx.principal, ofBody(input));
      }),
    /** `GET /workers/retirement-candidates` */
    retirementCandidates: readProcedure.query(({ ctx }) =>
      handlers.retirementCandidates(ctx.principal),
    ),
    /** `POST /workers/auto-retire-batch` */
    autoRetireBatch: writeProcedure
      .input(body<z.input<typeof AutoRetireWorkersBatchSchema>>())
      .mutation(async ({ ctx, input }) => {
        await ctx.writable("/api/v1/workers/auto-retire-batch");
        return handlers.autoRetireBatch(ctx.principal, () =>
          Promise.resolve(ofBody(input)),
        );
      }),
    /** `POST /workers/:id/auto-retire` */
    autoRetire: writeProcedure
      .input(
        z.object({
          id: Id,
          body: body<z.input<typeof AutoRetireWorkerSchema>>(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(`/api/v1/workers/${segment(input.id)}/auto-retire`);
        return handlers.autoRetire(ctx.principal, input.id, ofBody(input.body));
      }),
    /** `POST /workers/:id/retire` */
    retire: writeProcedure
      .input(z.object({ id: Id, body: body<RetireWorkerVersion>() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(`/api/v1/workers/${segment(input.id)}/retire`);
        return actions.retireWorker(
          ctx.principal,
          input.id,
          ofBody(input.body),
        );
      }),
  });
}

export function platformRouter(
  handlers: PlatformHandlers,
  actions: ReleaseActions,
) {
  return router({
    /** `POST /platform/deployments` */
    request: writeProcedure
      .input(body<CreatePlatformDeployment>())
      .mutation(async ({ ctx, input }) => {
        await ctx.writable("/api/v1/platform/deployments");
        return actions.requestPlatformDeployment(ctx.principal, ofBody(input));
      }),
    /** `POST /platform/plans` */
    recordPlan: writeProcedure
      .input(body<RecordTofuPlan>())
      .mutation(async ({ ctx, input }) => {
        await ctx.writable("/api/v1/platform/plans");
        return handlers.recordPlan(ctx.principal, ofBody(input));
      }),
    /** `GET /platform/plans/:id` */
    plan: readProcedure
      .input(ById)
      .query(({ ctx, input }) => handlers.plan(ctx.principal, input.id)),
  });
}
