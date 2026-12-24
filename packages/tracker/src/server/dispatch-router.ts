import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  DispatchClientError,
  NOOP_TRACKER_DISPATCH_CLIENT,
  type TrackerDispatchClient,
} from "#infrastructure/agents-dispatch.ts";
import { DispatchProviderChoiceSchema } from "@shepherdjerred/agent-identity/dispatch-contract";
import { IdentifierSchema, IssueReferenceSchema } from "#shared/schema.ts";
import { mutation, procedure, t } from "./rpc.ts";

const MAX_DISPATCH_DESCRIPTION_LENGTH = 100_000;

function dispatchClient(
  client: TrackerDispatchClient | undefined,
): TrackerDispatchClient {
  return client ?? NOOP_TRACKER_DISPATCH_CLIENT;
}

function toTRPCError(error: unknown): never {
  if (error instanceof TRPCError) throw error;
  if (error instanceof DispatchClientError) {
    const code =
      error.code === "BAD_GATEWAY"
        ? "INTERNAL_SERVER_ERROR"
        : error.code === "TIMEOUT"
          ? "TIMEOUT"
          : error.code;
    throw new TRPCError({ code, message: error.message, cause: error });
  }
  throw error;
}

async function runDispatch<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    toTRPCError(error);
  }
}

export const dispatchRouter = t.router({
  status: procedure.query(({ ctx }) =>
    runDispatch(() => dispatchClient(ctx.dispatch).status()),
  ),
  forIssue: procedure
    .input(IssueReferenceSchema)
    .query(({ ctx, input }) =>
      runDispatch(() =>
        dispatchClient(ctx.dispatch).forIssue(input.identifier),
      ),
    ),
  forIssues: procedure
    .input(z.object({ identifiers: z.array(IdentifierSchema).max(500) }))
    .query(({ ctx, input }) =>
      runDispatch(() =>
        dispatchClient(ctx.dispatch).forIssues(input.identifiers),
      ),
    ),
  enqueue: mutation
    .input(
      IssueReferenceSchema.extend({
        provider: DispatchProviderChoiceSchema.default("auto"),
        worker: z.string().trim().min(1).max(64).nullable().optional(),
        note: z.string().max(4000).optional(),
        restartPrReady: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const issue = await ctx.issues.byIdentifier(input.identifier);
      const worker =
        input.worker === undefined || input.worker === "auto"
          ? null
          : input.worker;
      return runDispatch(() =>
        dispatchClient(ctx.dispatch).enqueue({
          issueIdentifier: issue.identifier,
          issueTitle: issue.title,
          issueDescription: issue.description.slice(
            0,
            MAX_DISPATCH_DESCRIPTION_LENGTH,
          ),
          issueEffort: issue.effort,
          issueKind: issue.kind,
          issueLabels: issue.labels.map((label) => label.name),
          provider: input.provider,
          worker,
          ...(input.note === undefined ? {} : { note: input.note }),
          ...(input.restartPrReady === undefined
            ? {}
            : { restartPrReady: input.restartPrReady }),
          requestedBy: input.actor.name,
        }),
      );
    }),
  cancel: mutation
    .input(
      IssueReferenceSchema.extend({
        assignmentId: z.string().min(1).optional(),
        reason: z.string().max(500).optional(),
      }),
    )
    .mutation(({ ctx, input }) =>
      runDispatch(() =>
        dispatchClient(ctx.dispatch).cancel({
          issueIdentifier: input.identifier,
          ...(input.assignmentId === undefined
            ? {}
            : { assignmentId: input.assignmentId }),
          ...(input.reason === undefined ? {} : { reason: input.reason }),
        }),
      ),
    ),
  takeOver: mutation
    .input(
      IssueReferenceSchema.extend({
        assignmentId: z.string().min(1).optional(),
      }),
    )
    .mutation(({ ctx, input }) =>
      runDispatch(() =>
        dispatchClient(ctx.dispatch).takeOver({
          issueIdentifier: input.identifier,
          ...(input.assignmentId === undefined
            ? {}
            : { assignmentId: input.assignmentId }),
        }),
      ),
    ),
  deliverGuidance: mutation
    .input(
      IssueReferenceSchema.extend({
        body: z.string().trim().min(1).max(32_000),
        commentId: z.string().trim().min(1).max(128).optional(),
      }),
    )
    .mutation(({ ctx, input }) =>
      runDispatch(() =>
        dispatchClient(ctx.dispatch).deliverGuidance({
          issueIdentifier: input.identifier,
          author: input.actor.name,
          body: input.body,
          ...(input.commentId === undefined
            ? {}
            : { commentId: input.commentId }),
        }),
      ),
    ),
});
