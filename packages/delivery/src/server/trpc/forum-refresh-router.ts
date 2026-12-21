import { z } from "zod";
import type {
  ImageRefreshIntentInput,
  ImageRefreshJobReceipt,
} from "#infrastructure/image-refresh/image-refresh-intents.ts";
import type {
  CompleteForumBaseline,
  FailForumBaselineSchema,
  PublishForumBundle,
  QualifiedForumBundleQuery,
  RequestForumBaseline,
} from "#shared/contract.ts";
import type { SubmittedWorkflowInput } from "#server/handlers/execution-handlers.ts";
import type { ForumHandlers } from "#server/forum-routes.ts";
import type { ImageRefreshHandlers } from "#server/image-refresh/image-refresh-routes.ts";
import {
  deliveryProcedure,
  readProcedure,
  router,
  writeProcedure,
} from "#server/browser/trpc.ts";
import {
  ByDeploymentId,
  ById,
  Id,
  body,
  ofBody,
  rest,
  segment,
} from "./helpers.ts";

export function forumRouter(handlers: ForumHandlers) {
  return router({
    /**
     * `GET /forum/bundles/qualified`
     * Uses `deliveryProcedure` (not `readProcedure`): `qualifiedForumBundle`
     * admits either `read` or `publish`, matching REST's `/api/*` exception.
     */
    qualifiedBundle: deliveryProcedure
      .input(body<QualifiedForumBundleQuery>())
      .query(({ ctx, input }) =>
        handlers.qualifiedBundle(ctx.principal, input),
      ),
    /** `POST /deployments/:id/forum-baseline-check` */
    verifyDeploymentBaseline: writeProcedure
      .input(ByDeploymentId)
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(
          rest.deployment(input.deploymentId, "forum-baseline-check"),
        );
        return handlers.verifyDeploymentBaseline(
          ctx.principal,
          input.deploymentId,
          ofBody({}),
        );
      }),
    /** `POST /forum/bundles` */
    publishBundle: writeProcedure
      .input(body<PublishForumBundle>())
      .mutation(async ({ ctx, input }) => {
        await ctx.writable("/api/v1/forum/bundles");
        return handlers.publishBundle(ctx.principal, ofBody(input));
      }),
    /** `GET /forum/bundles/pending` */
    pendingBundles: readProcedure.query(({ ctx }) =>
      handlers.pendingBundles(ctx.principal),
    ),
    /** `POST /forum/bundles/:id/qualify` */
    qualifyBundle: writeProcedure
      .input(ById)
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(
          `/api/v1/forum/bundles/${segment(input.id)}/qualify`,
        );
        return handlers.qualifyBundle(ctx.principal, input.id, ofBody({}));
      }),
    /** `POST /forum/baselines` */
    requestBaseline: writeProcedure
      .input(body<RequestForumBaseline>())
      .mutation(async ({ ctx, input }) => {
        await ctx.writable("/api/v1/forum/baselines");
        return handlers.requestBaseline(ctx.principal, ofBody(input));
      }),
    /** `GET /forum/baselines/pending` */
    pendingBaselines: readProcedure.query(({ ctx }) =>
      handlers.pendingBaselines(ctx.principal),
    ),
    /** `GET /forum/baselines/:id` */
    baseline: readProcedure
      .input(ById)
      .query(({ ctx, input }) => handlers.baseline(ctx.principal, input.id)),
    /** `POST /forum/baselines/:id/submitted` */
    submittedBaseline: writeProcedure
      .input(z.object({ id: Id, body: body<SubmittedWorkflowInput>() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(rest.forumBaseline(input.id, "submitted"));
        return handlers.submittedBaseline(
          ctx.principal,
          input.id,
          ofBody(input.body),
        );
      }),
    /** `POST /forum/baselines/:id/complete` */
    completeBaseline: writeProcedure
      .input(z.object({ id: Id, body: body<CompleteForumBaseline>() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(rest.forumBaseline(input.id, "complete"));
        return handlers.completeBaseline(
          ctx.principal,
          input.id,
          ofBody(input.body),
        );
      }),
    /** `POST /forum/baselines/:id/fail` */
    failBaseline: writeProcedure
      .input(
        z.object({
          id: Id,
          body: body<z.input<typeof FailForumBaselineSchema>>(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(rest.forumBaseline(input.id, "fail"));
        return handlers.failBaseline(
          ctx.principal,
          input.id,
          ofBody(input.body),
        );
      }),
  });
}

export function imageRefreshRouter(handlers: ImageRefreshHandlers) {
  return router({
    /** `GET /image-refresh/readiness` */
    readiness: readProcedure.query(({ ctx }) =>
      handlers.readiness(ctx.principal),
    ),
    /** `GET /image-refresh/services?sourceRevision=` */
    services: readProcedure
      .input(z.object({ sourceRevision: z.string() }))
      .query(({ ctx, input }) =>
        handlers.services(ctx.principal, input.sourceRevision),
      ),
    /** `POST /image-refresh/intents` */
    createIntent: writeProcedure
      .input(body<ImageRefreshIntentInput>())
      .mutation(async ({ ctx, input }) => {
        await ctx.writable("/api/v1/image-refresh/intents");
        return handlers.createIntent(ctx.principal, ofBody(input));
      }),
    /** `GET /image-refresh/intents/active` */
    activeIntent: readProcedure.query(({ ctx }) =>
      handlers.activeIntent(ctx.principal),
    ),
    /** `GET /image-refresh/intents/:id` */
    intent: readProcedure
      .input(ById)
      .query(({ ctx, input }) => handlers.intent(ctx.principal, input.id)),
    /** `POST /image-refresh/intents/:id/bind-job` */
    bindJob: writeProcedure
      .input(z.object({ id: Id, body: body<ImageRefreshJobReceipt>() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(rest.imageRefreshIntent(input.id, "bind-job"));
        return handlers.bindJob(ctx.principal, input.id, ofBody(input.body));
      }),
    /** `POST /image-refresh/intents/:id/cancel` */
    cancelIntent: writeProcedure
      .input(ById)
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(rest.imageRefreshIntent(input.id, "cancel"));
        return handlers.cancelIntent(ctx.principal, input.id);
      }),
    /** `POST /image-refresh/intents/:id/settle` */
    settleIntent: writeProcedure
      .input(ById)
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(rest.imageRefreshIntent(input.id, "settle"));
        return handlers.settleIntent(ctx.principal, input.id);
      }),
    /** `POST /image-refresh/intents/:id/recover-terminal` */
    recoverTerminalIntent: writeProcedure
      .input(ById)
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(
          rest.imageRefreshIntent(input.id, "recover-terminal"),
        );
        return handlers.recoverTerminalIntent(ctx.principal, input.id);
      }),
  });
}
