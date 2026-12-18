import { z } from "zod";
import type { AutoRetireWorkerSchema } from "#infrastructure/worker-pool/auto-retirement.ts";
import type {
  CreatePlatformDeployment,
  RecordTofuPlan,
  RegisterWorkerVersion,
  RetireWorkerVersion,
} from "#shared/contract.ts";
import type { ReleaseActions } from "#server/browser/release-actions.ts";
import type { PlatformHandlers } from "#server/platform-routes.ts";
import type { WorkerHandlers } from "#server/worker-routes.ts";
import { readProcedure, router, writeProcedure } from "#server/browser/trpc.ts";
import { ById, Id, body, ofBody, segment } from "./helpers.ts";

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
