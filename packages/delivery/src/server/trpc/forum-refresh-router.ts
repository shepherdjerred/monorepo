import { z } from "zod";
import type {
  CompleteForumBaseline,
  FailForumBaselineSchema,
  PublishForumBundle,
  QualifiedForumBundleQuery,
  RequestForumBaseline,
} from "#shared/contract.ts";
import type { SubmittedWorkflowInput } from "#server/handlers/execution-handlers.ts";
import type { ForumHandlers } from "#server/forum-routes.ts";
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
