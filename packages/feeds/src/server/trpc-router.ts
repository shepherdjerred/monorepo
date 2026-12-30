import {
  createConsoleTRPC,
  type ConsoleTRPCContext,
} from "@shepherdjerred/console-server";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  CreateUserFeedBodySchema,
  DeletedResponseSchema,
  EntriesListInputSchema,
  EntriesResponseSchema,
  FeedIdResponseSchema,
  FeedsListResponseSchema,
  MarkAllReadBodySchema,
  PollRunSummarySchema,
  RetentionRunInputSchema,
  RetentionRunResultSchema,
  SummaryResponseSchema,
  UpdateEntriesStateBodySchema,
  UpdatedCountResponseSchema,
  UpdateUserFeedBodySchema,
} from "@shepherdjerred/feeds/shared/contract.ts";
import type { FeedsService, FeedsServiceResult } from "./service.ts";

export type FeedsTRPCContext = ConsoleTRPCContext & {
  readonly service: FeedsService;
};

const { router, viewerProcedure, machineProcedure } =
  createConsoleTRPC<FeedsTRPCContext>();

const UpdateFeedInputSchema = z.strictObject({
  id: z.number().int().positive(),
  body: UpdateUserFeedBodySchema,
});

const DeleteFeedInputSchema = z.strictObject({
  id: z.number().int().positive(),
});

function unwrapResult<T>(result: FeedsServiceResult<T>): T {
  if (result.ok) return result.data;
  switch (result.kind) {
    case "forbidden":
      throw new TRPCError({ code: "FORBIDDEN", message: result.message });
    case "not-found":
      throw new TRPCError({ code: "NOT_FOUND", message: result.message });
    case "conflict":
      throw new TRPCError({ code: "CONFLICT", message: result.message });
    case "invalid":
      throw new TRPCError({ code: "BAD_REQUEST", message: result.message });
  }
}

export const feedsRouter = router({
  summary: router({
    get: viewerProcedure
      .output(SummaryResponseSchema)
      .query(({ ctx }) => ctx.service.summary()),
  }),
  entries: router({
    list: viewerProcedure
      .input(EntriesListInputSchema)
      .output(EntriesResponseSchema)
      .query(({ ctx, input }) => ctx.service.entries(input)),
    updateState: viewerProcedure
      .input(UpdateEntriesStateBodySchema)
      .output(UpdatedCountResponseSchema)
      .mutation(({ ctx, input }) => ctx.service.updateEntriesState(input)),
    markAllRead: viewerProcedure
      .input(MarkAllReadBodySchema)
      .output(UpdatedCountResponseSchema)
      .mutation(({ ctx, input }) => ctx.service.markAllRead(input)),
  }),
  feeds: router({
    list: viewerProcedure
      .output(FeedsListResponseSchema)
      .query(({ ctx }) => ctx.service.listFeeds()),
    create: viewerProcedure
      .input(CreateUserFeedBodySchema)
      .output(FeedIdResponseSchema)
      .mutation(async ({ ctx, input }) =>
        unwrapResult(await ctx.service.createUserFeed(input)),
      ),
    update: viewerProcedure
      .input(UpdateFeedInputSchema)
      .output(FeedIdResponseSchema)
      .mutation(async ({ ctx, input }) =>
        unwrapResult(await ctx.service.updateUserFeed(input.id, input.body)),
      ),
    delete: viewerProcedure
      .input(DeleteFeedInputSchema)
      .output(DeletedResponseSchema)
      .mutation(async ({ ctx, input }) =>
        unwrapResult(await ctx.service.deleteUserFeed(input.id)),
      ),
  }),
  refresh: router({
    run: viewerProcedure
      .output(PollRunSummarySchema)
      .mutation(({ ctx }) => ctx.service.refreshConsole()),
  }),
  retention: router({
    run: viewerProcedure
      .input(RetentionRunInputSchema)
      .output(RetentionRunResultSchema)
      .mutation(({ ctx, input }) => ctx.service.runRetention(input)),
  }),
  internal: router({
    refresh: machineProcedure("refresh")
      .output(PollRunSummarySchema)
      .mutation(({ ctx }) => ctx.service.refreshInternal()),
    retention: machineProcedure("retention")
      .input(RetentionRunInputSchema)
      .output(RetentionRunResultSchema)
      .mutation(({ ctx, input }) => ctx.service.runRetention(input)),
  }),
});

export type FeedsRouter = typeof feedsRouter;
