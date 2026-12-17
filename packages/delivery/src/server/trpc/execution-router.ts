import { z } from "zod";
import type { Delivery } from "#infrastructure/delivery.ts";
import type {
  ExecutorIdentity,
  FinishDeploymentSchema,
  StageRequestSchema,
} from "#shared/contract.ts";
import type { DriftObservation } from "#shared/model/monitor-contract.ts";
import type { AttestationRequest } from "#shared/model/route-contract.ts";
import type { MonitorObservationRequest } from "#shared/model/routes-client.ts";
import type {
  ClaimDeploymentRequest,
  ClaimHandlers,
} from "#server/claim-route.ts";
import type {
  ExecutionHandlers,
  OrphanDeploymentInput,
  SubmittedWorkflowInput,
} from "#server/handlers/execution-handlers.ts";
import type { SelectionHandlers } from "#server/selection-routes.ts";
import { isExistingStageSettlement } from "#server/stage-settlement.ts";
import { readProcedure, router, writeProcedure } from "#server/browser/trpc.ts";
import { Id, body, ofBody, rest, segment } from "./helpers.ts";

export function deploymentExecutionProcedures(deps: {
  readonly delivery: Delivery;
  readonly execution: ExecutionHandlers;
  readonly claim: ClaimHandlers;
  readonly selection: SelectionHandlers;
}) {
  const { delivery, execution, claim, selection } = deps;
  return {
    /** `POST /deployments/:id/claim` */
    claim: writeProcedure
      .input(
        z.object({ id: Id, body: body<ClaimDeploymentRequest>().optional() }),
      )
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(rest.deployment(input.id, "claim"));
        return claim.claim(ctx.principal, input.id, ofBody(input.body ?? {}));
      }),
    /** `POST /deployments/:id/handoff` */
    handoff: writeProcedure
      .input(z.object({ id: Id, body: body<ExecutorIdentity>() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(rest.deployment(input.id, "handoff"));
        return claim.handoff(ctx.principal, input.id, ofBody(input.body));
      }),
    /** `POST /deployments/:id/successor` */
    successor: writeProcedure
      .input(z.object({ id: Id, body: body<ExecutorIdentity>() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(rest.deployment(input.id, "successor"));
        return claim.successor(ctx.principal, input.id, ofBody(input.body));
      }),
    /** `POST /deployments/:id/attestations` */
    attest: writeProcedure
      .input(z.object({ id: Id, body: body<AttestationRequest>() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(rest.deployment(input.id, "attestations"));
        return claim.attest(ctx.principal, input.id, ofBody(input.body));
      }),
    /** `POST /deployments/:id/lease` */
    renewLease: writeProcedure
      .input(z.object({ id: Id, body: body<ExecutorIdentity>() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(rest.deployment(input.id, "lease"));
        return claim.renewLease(ctx.principal, input.id, ofBody(input.body));
      }),
    /** `POST /deployments/:id/orphan` */
    orphan: writeProcedure
      .input(z.object({ id: Id, body: body<OrphanDeploymentInput>() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(rest.deployment(input.id, "orphan"));
        return execution.orphanDeployment(
          ctx.principal,
          input.id,
          ofBody(input.body),
        );
      }),
    /** `POST /deployments/:id/stages` */
    stage: writeProcedure
      .input(
        z.object({ id: Id, body: body<z.input<typeof StageRequestSchema>>() }),
      )
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(rest.deployment(input.id, "stages"), () =>
          isExistingStageSettlement(delivery, input.id, input.body),
        );
        return execution.recordStage(
          ctx.principal,
          input.id,
          ofBody(input.body),
        );
      }),
    /** `POST /deployments/:id/finish` */
    finish: writeProcedure
      .input(
        z.object({
          id: Id,
          body: body<z.input<typeof FinishDeploymentSchema>>(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(rest.deployment(input.id, "finish"));
        return execution.finishDeployment(
          ctx.principal,
          input.id,
          ofBody(input.body),
        );
      }),
    /** `POST /deployments/:id/monitor/observations` */
    observeMonitor: writeProcedure
      .input(z.object({ id: Id, body: body<MonitorObservationRequest>() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(rest.deployment(input.id, "monitor/observations"));
        return selection.observeMonitor(
          ctx.principal,
          input.id,
          ofBody(input.body),
        );
      }),
    /** `POST /deployments/:id/drift` */
    recordDrift: writeProcedure
      .input(z.object({ id: Id, body: body<DriftObservation>() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(rest.deployment(input.id, "drift"));
        return selection.recordDrift(
          ctx.principal,
          input.id,
          ofBody(input.body),
        );
      }),
  };
}

export function dispatchRouter(execution: ExecutionHandlers) {
  return router({
    /** `GET /dispatch/pending` */
    pending: readProcedure.query(({ ctx }) =>
      execution.pendingDispatch(ctx.principal),
    ),
    /** `GET /dispatch/monitor` */
    monitor: readProcedure.query(({ ctx }) =>
      execution.monitorDispatch(ctx.principal),
    ),
    /** `POST /reconcile` */
    reconcile: writeProcedure.mutation(async ({ ctx }) => {
      await ctx.writable("/api/v1/reconcile");
      return execution.reconcile(ctx.principal);
    }),
    /** `POST /dispatch/:id/submitted` */
    submitted: writeProcedure
      .input(z.object({ id: Id, body: body<SubmittedWorkflowInput>() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(`/api/v1/dispatch/${segment(input.id)}/submitted`);
        return execution.submittedDispatch(
          ctx.principal,
          input.id,
          ofBody(input.body),
        );
      }),
  });
}

export function monitorsRouter(selection: SelectionHandlers) {
  return router({
    /** `GET /monitors/watching` */
    watching: readProcedure.query(({ ctx }) =>
      selection.watchingMonitors(ctx.principal),
    ),
  });
}

export function driftRouter(selection: SelectionHandlers) {
  return router({
    /** `GET /drift/self-healing` */
    selfHealing: readProcedure.query(({ ctx }) =>
      selection.selfHealing(ctx.principal),
    ),
  });
}

export function removalsRouter(selection: SelectionHandlers) {
  return router({
    /** `GET /removals` */
    list: readProcedure.query(({ ctx }) =>
      selection.pendingRemovals(ctx.principal),
    ),
  });
}
