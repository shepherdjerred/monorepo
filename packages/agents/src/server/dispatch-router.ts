import { z } from "zod";
import {
  CancelDispatchInputSchema,
  DeliverGuidanceRequestSchema,
  DispatchTickInputSchema,
  EnqueueDispatchInputSchema,
  ForIssuesDispatchInputSchema,
  TakeOverDispatchInputSchema,
} from "@shepherdjerred/agent-identity/dispatch-contract";
import {
  opsProcedure,
  readProcedure,
  requireScopes,
  router,
} from "#server/trpc-procedures.ts";

const dispatchWriteProcedure = requireScopes([
  "write",
  "hub",
  "device",
  "service",
]);

const ForIssueInputSchema = z.object({
  issueIdentifier: z.string().trim().min(1).max(64),
});

export const dispatchRouter = router({
  status: readProcedure.query(({ ctx }) => ctx.dispatcher.status()),

  forIssue: readProcedure
    .input(ForIssueInputSchema)
    .query(({ ctx, input }) => ctx.dispatcher.forIssue(input.issueIdentifier)),

  forIssues: readProcedure
    .input(ForIssuesDispatchInputSchema)
    .query(({ ctx, input }) =>
      ctx.dispatcher.forIssues(input.issueIdentifiers),
    ),

  enqueue: dispatchWriteProcedure
    .input(EnqueueDispatchInputSchema)
    .mutation(({ ctx, input }) => ctx.dispatcher.enqueue(input)),

  cancel: dispatchWriteProcedure
    .input(CancelDispatchInputSchema)
    .mutation(({ ctx, input }) => ctx.dispatcher.cancel(input)),

  deliverGuidance: dispatchWriteProcedure
    .input(DeliverGuidanceRequestSchema)
    .mutation(({ ctx, input }) => ctx.dispatcher.deliverGuidance(input)),

  takeOver: dispatchWriteProcedure
    .input(TakeOverDispatchInputSchema)
    .mutation(({ ctx, input }) => ctx.dispatcher.takeOver(input)),

  tick: opsProcedure
    .input(DispatchTickInputSchema.optional())
    .mutation(({ ctx, input }) => ctx.dispatcher.tick(input ?? {})),
});
