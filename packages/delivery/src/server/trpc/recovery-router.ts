import { z } from "zod";
import type { Delivery } from "#infrastructure/delivery.ts";
import type {
  AdmitContentRecoveryRepair,
  AdmitPlatformRecoveryApply,
  ApprovePlatformRecoveryPlan,
  CompleteContentRecovery,
  CompletePlatformRecovery,
  CompleteWorkerRecovery,
  ContentBarrierRestoration,
  ContentRecoveryNativeReceipt,
  ContentRecoveryOwnership,
  DispatchBarrier,
  FailPlatformRecoverySchema,
  FailWorkerRecoverySchema,
  PlatformRecoveryNativeReceipt,
  RecordPlatformRecoveryPlan,
  RecoverDeploymentSchema,
  RequestContentRecovery,
  RequestPlatformRecovery,
  RequestWorkerRecovery,
} from "#shared/contract.ts";
import type {
  AbandonRecoveryIntentSchema,
  RecoveryIntentRequest,
} from "#shared/model/route-contract.ts";
import type { ContentRecoveryHandlers } from "#server/content-recovery-routes.ts";
import type { SubmittedWorkflowInput } from "#server/handlers/execution-handlers.ts";
import type { PlatformRecoveryHandlers } from "#server/platform-recovery-routes.ts";
import type { RecoveryHandlers } from "#server/recovery-route.ts";
import type { SelectionHandlers } from "#server/selection-routes.ts";
import type { WorkerRecoveryHandlers } from "#server/worker-recovery-routes.ts";
import { readProcedure, router, writeProcedure } from "#server/browser/trpc.ts";
import { ById, Id, body, idMutation, ofBody, rest } from "./helpers.ts";

export function recoveryIntentRouter(deps: {
  readonly delivery: Delivery;
  readonly selection: SelectionHandlers;
  readonly recovery: RecoveryHandlers;
}) {
  const { delivery, selection, recovery } = deps;
  return router({
    /** `GET /recovery-intents/:id` */
    detail: readProcedure
      .input(ById)
      .query(({ input }) => delivery.recoveryIntent(input.id)),
    /** `GET /recovery-intents?status=pending` */
    list: readProcedure
      .input(z.object({ status: z.string().optional() }).optional())
      .query(({ ctx, input }) =>
        recovery.listPending(ctx.principal, input?.status),
      ),
    /** `POST /deployments/:id/recovery-intents` */
    create: writeProcedure
      .input(
        z.object({ deploymentId: Id, body: body<RecoveryIntentRequest>() }),
      )
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(
          rest.deployment(input.deploymentId, "recovery-intents"),
        );
        return selection.createRecoveryIntent(
          ctx.principal,
          input.deploymentId,
          ofBody(input.body),
        );
      }),
    /** `POST /recovery-intents/:id/settle` */
    settle: writeProcedure
      .input(
        z.object({
          id: Id,
          body: body<z.input<typeof RecoverDeploymentSchema>>(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(rest.recoveryIntent(input.id, "settle"));
        return recovery.settle(ctx.principal, input.id, ofBody(input.body));
      }),
    /** `POST /recovery-intents/:id/abandon` */
    abandon: writeProcedure
      .input(
        z.object({
          id: Id,
          body: body<z.input<typeof AbandonRecoveryIntentSchema>>(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(rest.recoveryIntent(input.id, "abandon"));
        return recovery.abandon(ctx.principal, input.id, ofBody(input.body));
      }),
  });
}

export function workerRecoveryRouter(handlers: WorkerRecoveryHandlers) {
  return router({
    /** `POST /deployments/:id/worker-recovery` */
    request: writeProcedure
      .input(
        z.object({ deploymentId: Id, body: body<RequestWorkerRecovery>() }),
      )
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(
          rest.deployment(input.deploymentId, "worker-recovery"),
        );
        return handlers.request(
          ctx.principal,
          input.deploymentId,
          ofBody(input.body),
        );
      }),
    /** `GET /worker-recovery/pending` */
    pending: readProcedure.query(({ ctx }) => handlers.pending(ctx.principal)),
    /** `GET /worker-recovery/:id/observation` */
    observation: readProcedure
      .input(ById)
      .query(({ ctx, input }) => handlers.observation(ctx.principal, input.id)),
    /** `GET /worker-recovery/:id` */
    detail: readProcedure
      .input(ById)
      .query(({ ctx, input }) => handlers.detail(ctx.principal, input.id)),
    /** `POST /worker-recovery/:id/submitted` */
    submitted: idMutation(
      body<SubmittedWorkflowInput>(),
      (id) => rest.workerRecovery(id, "submitted"),
      (principal, id, read) => handlers.submitted(principal, id, read),
    ),
    /** `POST /worker-recovery/:id/complete` */
    complete: idMutation(
      body<CompleteWorkerRecovery>(),
      (id) => rest.workerRecovery(id, "complete"),
      (principal, id, read) => handlers.complete(principal, id, read),
    ),
    /** `POST /worker-recovery/:id/fail` */
    fail: idMutation(
      body<z.input<typeof FailWorkerRecoverySchema>>(),
      (id) => rest.workerRecovery(id, "fail"),
      (principal, id, read) => handlers.fail(principal, id, read),
    ),
  });
}

export function platformRecoveryRouter(handlers: PlatformRecoveryHandlers) {
  return router({
    /** `POST /platform-recovery/:id/approve` */
    decide: writeProcedure
      .input(z.object({ id: Id, body: body<ApprovePlatformRecoveryPlan>() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(rest.platformRecovery(input.id, "approve"));
        return handlers.actions.decidePlatformRecoveryPlan(
          ctx.principal,
          input.id,
          ofBody(input.body),
        );
      }),
    /** `POST /deployments/:id/platform-recovery` */
    request: writeProcedure
      .input(
        z.object({ deploymentId: Id, body: body<RequestPlatformRecovery>() }),
      )
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(
          rest.deployment(input.deploymentId, "platform-recovery"),
        );
        return handlers.request(
          ctx.principal,
          input.deploymentId,
          ofBody(input.body),
        );
      }),
    /** `GET /platform-recovery/pending` */
    pending: readProcedure.query(({ ctx }) => handlers.pending(ctx.principal)),
    /** `GET /platform-recovery/:id` */
    detail: readProcedure
      .input(ById)
      .query(({ ctx, input }) => handlers.detail(ctx.principal, input.id)),
    /** `POST /platform-recovery/:id/submitted` */
    submitted: idMutation(
      body<SubmittedWorkflowInput>(),
      (id) => rest.platformRecovery(id, "submitted"),
      (principal, id, read) => handlers.submitted(principal, id, read),
    ),
    /** `POST /platform-recovery/:id/complete` */
    complete: idMutation(
      body<CompletePlatformRecovery>(),
      (id) => rest.platformRecovery(id, "complete"),
      (principal, id, read) => handlers.complete(principal, id, read),
    ),
    /** `POST /platform-recovery/:id/fail` */
    fail: idMutation(
      body<z.input<typeof FailPlatformRecoverySchema>>(),
      (id) => rest.platformRecovery(id, "fail"),
      (principal, id, read) => handlers.fail(principal, id, read),
    ),
    /** `POST /platform-recovery/:id/native` */
    recordNative: writeProcedure
      .input(z.object({ id: Id, body: body<PlatformRecoveryNativeReceipt>() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(rest.platformRecovery(input.id, "native"));
        return handlers.recordNative(
          ctx.principal,
          input.id,
          ofBody(input.body),
        );
      }),
    /** `POST /platform-recovery/:id/plan` */
    recordPlan: writeProcedure
      .input(z.object({ id: Id, body: body<RecordPlatformRecoveryPlan>() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(rest.platformRecovery(input.id, "plan"));
        return handlers.recordPlan(ctx.principal, input.id, ofBody(input.body));
      }),
    /** `GET /platform-recovery/:id/plan` */
    plan: readProcedure
      .input(ById)
      .query(({ ctx, input }) => handlers.plan(ctx.principal, input.id)),
    /** `POST /platform-recovery/:id/admit-apply` */
    admitApply: writeProcedure
      .input(z.object({ id: Id, body: body<AdmitPlatformRecoveryApply>() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(rest.platformRecovery(input.id, "admit-apply"));
        return handlers.admitApply(ctx.principal, input.id, ofBody(input.body));
      }),
  });
}

export function contentRecoveryRouter(handlers: ContentRecoveryHandlers) {
  return router({
    /** `POST /deployments/:id/content-recovery` */
    request: writeProcedure
      .input(
        z.object({ deploymentId: Id, body: body<RequestContentRecovery>() }),
      )
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(
          rest.deployment(input.deploymentId, "content-recovery"),
        );
        return handlers.request(
          ctx.principal,
          input.deploymentId,
          ofBody(input.body),
        );
      }),
    /** `GET /content-recovery/:id` */
    detail: readProcedure
      .input(ById)
      .query(({ ctx, input }) => handlers.detail(ctx.principal, input.id)),
    /** `POST /content-recovery/:id/native` */
    recordNative: writeProcedure
      .input(z.object({ id: Id, body: body<ContentRecoveryNativeReceipt>() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(rest.contentRecovery(input.id, "native"));
        return handlers.recordNative(
          ctx.principal,
          input.id,
          ofBody(input.body),
        );
      }),
    /** `POST /content-recovery/:id/barrier` */
    recordBarrier: writeProcedure
      .input(z.object({ id: Id, body: body<DispatchBarrier>() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(rest.contentRecovery(input.id, "barrier"));
        return handlers.recordBarrier(
          ctx.principal,
          input.id,
          ofBody(input.body),
        );
      }),
    /** `POST /content-recovery/:id/admit-repair` */
    admitRepair: writeProcedure
      .input(z.object({ id: Id, body: body<AdmitContentRecoveryRepair>() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(rest.contentRecovery(input.id, "admit-repair"));
        return handlers.admitRepair(
          ctx.principal,
          input.id,
          ofBody(input.body),
        );
      }),
    /** `POST /content-recovery/:id/complete` */
    complete: writeProcedure
      .input(z.object({ id: Id, body: body<CompleteContentRecovery>() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(rest.contentRecovery(input.id, "complete"));
        return handlers.complete(ctx.principal, input.id, ofBody(input.body));
      }),
    /** `POST /content-recovery/:id/fail` */
    fail: writeProcedure
      .input(z.object({ id: Id, body: body<{ message: string }>() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(rest.contentRecovery(input.id, "fail"));
        return handlers.fail(ctx.principal, input.id, ofBody(input.body));
      }),
    /** `POST /content-recovery/:id/admit-restore` */
    admitRestore: writeProcedure
      .input(z.object({ id: Id, body: body<ContentRecoveryOwnership>() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(rest.contentRecovery(input.id, "admit-restore"));
        return handlers.admitRestore(
          ctx.principal,
          input.id,
          ofBody(input.body),
        );
      }),
    /** `POST /content-recovery/:id/restored` */
    restored: writeProcedure
      .input(z.object({ id: Id, body: body<ContentBarrierRestoration>() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(rest.contentRecovery(input.id, "restored"));
        return handlers.restored(ctx.principal, input.id, ofBody(input.body));
      }),
  });
}
