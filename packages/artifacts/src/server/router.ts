import {
  BoardIndexSchema,
  FeedbackClaimResponseSchema,
} from "#shared/contract.ts";
import { z } from "zod";
import {
  ArtifactDetailSchema,
  ArtifactListInputSchema,
  ArtifactRefInputSchema,
  ArtifactRenameInputSchema,
  ArtifactStateViewSchema,
  ArtifactSummarySchema,
  BoardApplyOpsInputSchema,
  BoardArchiveInputSchema,
  BoardCreateInputSchema,
  BoardDocumentSchema,
  BoardKeepInputSchema,
  BoardListInputSchema,
  BoardRefInputSchema,
  BoardReplaceInputSchema,
  BoardSummarySchema,
  BoardUpdateInputSchema,
  CommentEditInputSchema,
  CommentRefInputSchema,
  FeedbackAckInputSchema,
  FeedbackAckOutputSchema,
  FeedbackClaimInputSchema,
  FeedbackPendingInputSchema,
  FeedbackPendingOutputSchema,
  FeedbackRedeliverInputSchema,
  FeedbackWaitersInputSchema,
  FeedbackWaitersOutputSchema,
  InboxListOutputSchema,
  LiveEventsInputSchema,
  MaintenanceCleanupOutputSchema,
  RotateTokenOutputSchema,
  StateGetInputSchema,
  StateResetInputSchema,
  StateSaveInputSchema,
  StateSubmitInputSchema,
  StateSubmitOutputSchema,
  ThreadCreateInputSchema,
  ThreadListInputSchema,
  ThreadRefInputSchema,
  ThreadReplyInputSchema,
  ThreadViewSchema,
  VersionRefInputSchema,
  VersionSummarySchema,
  VersionViewSchema,
} from "#shared/procedures.ts";
import {
  ArtifactListPageInputSchema,
  ArtifactListPageOutputSchema,
  BoardListPageInputSchema,
  BoardListPageOutputSchema,
  BoardMentionsInputSchema,
  BoardMentionsResultSchema,
  EventListInputSchema,
  EventListOutputSchema,
  ThreadListPageInputSchema,
  ThreadListPageOutputSchema,
} from "#shared/pagination-procedures.ts";
import {
  WorkbookApplyInputSchema,
  WorkbookCreateInputSchema,
  WorkbookInputRequestSchema,
  WorkbookReadInputSchema,
  WorkbookRequestInputSchema,
  WorkbookSubmitInputSchema,
  WorkbookViewSchema,
} from "#shared/workbook-procedures.ts";
import { TRPCError } from "@trpc/server";
import { ArtifactsError } from "#application/errors.ts";
import {
  internalProcedure,
  mutation,
  procedure,
  t,
  trpcErrorOf,
} from "./rpc.ts";
import { liveEvents } from "./streams.ts";

const Ok = z.strictObject({ ok: z.literal(true) });

const boardsRouter = t.router({
  list: procedure
    .input(BoardListInputSchema)
    .output(z.array(BoardSummarySchema))
    .query(({ ctx, input }) => ctx.services.boards.list(input)),
  listPage: procedure
    .input(BoardListPageInputSchema)
    .output(BoardListPageOutputSchema)
    .query(({ ctx, input }) => ctx.services.pages.boards(input)),
  get: procedure
    .input(BoardRefInputSchema)
    .output(
      z.strictObject({
        board: BoardSummarySchema,
        index: BoardIndexSchema,
        artifacts: z.array(ArtifactSummarySchema),
      }),
    )
    .query(({ ctx, input }) => ctx.services.boards.get(input.slug)),
  create: mutation
    .input(BoardCreateInputSchema)
    .output(BoardSummarySchema)
    .mutation(({ ctx, input }) =>
      ctx.services.boards.create(input, ctx.caller, ctx.requestId),
    ),
  update: mutation
    .input(BoardUpdateInputSchema)
    .output(BoardSummarySchema)
    .mutation(({ ctx, input }) =>
      ctx.services.boards.update(input, ctx.caller, ctx.requestId),
    ),
  archive: mutation
    .input(BoardArchiveInputSchema)
    .output(BoardSummarySchema)
    .mutation(({ ctx, input }) =>
      ctx.services.boards.archive(input, ctx.caller, ctx.requestId),
    ),
  setKeep: mutation
    .input(BoardKeepInputSchema)
    .output(BoardSummarySchema)
    .mutation(({ ctx, input }) =>
      ctx.services.boards.setKeep(input, ctx.caller, ctx.requestId),
    ),
  touch: mutation
    .input(BoardRefInputSchema)
    .output(Ok)
    .mutation(({ ctx, input }) => ctx.services.boards.touch(input.slug)),
  applyOps: mutation
    .input(BoardApplyOpsInputSchema)
    .output(BoardDocumentSchema)
    .mutation(({ ctx, input }) =>
      ctx.services.boards.applyOps(input, ctx.caller, ctx.requestId),
    ),
  replace: mutation
    .input(BoardReplaceInputSchema)
    .output(BoardDocumentSchema)
    .mutation(({ ctx, input }) =>
      ctx.services.boards.replace(input, ctx.caller, ctx.requestId),
    ),
  mentions: procedure
    .input(BoardMentionsInputSchema)
    .output(BoardMentionsResultSchema)
    .query(({ ctx, input }) => ctx.services.mentions.forBoard(input)),
});

const artifactsRouter = t.router({
  list: procedure
    .input(ArtifactListInputSchema)
    .output(z.array(ArtifactSummarySchema))
    .query(({ ctx, input }) => ctx.services.artifacts.list(input)),
  listPage: procedure
    .input(ArtifactListPageInputSchema)
    .output(ArtifactListPageOutputSchema)
    .query(({ ctx, input }) => ctx.services.pages.artifacts(input)),
  get: procedure
    .input(ArtifactRefInputSchema)
    .output(ArtifactDetailSchema)
    .query(({ ctx, input }) => ctx.services.artifacts.get(input.id)),
  rename: mutation
    .input(ArtifactRenameInputSchema)
    .output(ArtifactSummarySchema)
    .mutation(({ ctx, input }) =>
      ctx.services.artifacts.rename(input, ctx.caller, ctx.requestId),
    ),
  delete: mutation
    .input(ArtifactRefInputSchema)
    .output(Ok)
    .mutation(({ ctx, input }) =>
      ctx.services.artifacts.delete(input.id, ctx.caller, ctx.requestId),
    ),
  versions: procedure
    .input(ArtifactRefInputSchema)
    .output(z.array(VersionSummarySchema))
    .query(({ ctx, input }) => ctx.services.artifacts.versions(input.id)),
});

const versionsRouter = t.router({
  get: procedure
    .input(VersionRefInputSchema)
    .output(VersionViewSchema)
    .query(({ ctx, input }) => ctx.services.artifacts.version(input.id)),
  rotateToken: mutation
    .input(VersionRefInputSchema)
    .output(RotateTokenOutputSchema)
    .mutation(({ ctx, input }) =>
      ctx.services.artifacts.rotateToken(input.id, ctx.caller, ctx.requestId),
    ),
});

const stateRouter = t.router({
  get: procedure
    .input(StateGetInputSchema)
    .output(ArtifactStateViewSchema.nullable())
    .query(({ ctx, input }) => ctx.services.state.get(input.artifactId)),
  save: mutation
    .input(StateSaveInputSchema)
    .output(ArtifactStateViewSchema)
    .mutation(({ ctx, input }) =>
      ctx.services.state.save(input, ctx.caller, ctx.requestId),
    ),
  reset: mutation
    .input(StateResetInputSchema)
    .output(Ok)
    .mutation(({ ctx, input }) =>
      ctx.services.state.reset(input.artifactId, ctx.caller, ctx.requestId),
    ),
  submit: mutation
    .input(StateSubmitInputSchema)
    .output(StateSubmitOutputSchema)
    .mutation(({ ctx, input }) =>
      ctx.services.state.submit(input, ctx.caller, ctx.requestId),
    ),
});

const threadsRouter = t.router({
  list: procedure
    .input(ThreadListInputSchema)
    .output(z.array(ThreadViewSchema))
    .query(({ ctx, input }) => ctx.services.threads.list(input)),
  listPage: procedure
    .input(ThreadListPageInputSchema)
    .output(ThreadListPageOutputSchema)
    .query(({ ctx, input }) => ctx.services.pages.threads(input)),
  get: procedure
    .input(ThreadRefInputSchema)
    .output(ThreadViewSchema)
    .query(({ ctx, input }) => ctx.services.threads.get(input.threadId)),
  create: mutation
    .input(ThreadCreateInputSchema)
    .output(ThreadViewSchema)
    .mutation(({ ctx, input }) =>
      ctx.services.threads.create(input, ctx.caller, ctx.requestId),
    ),
  reply: mutation
    .input(ThreadReplyInputSchema)
    .output(ThreadViewSchema)
    .mutation(({ ctx, input }) =>
      ctx.services.threads.reply(input, ctx.caller, ctx.requestId),
    ),
  resolve: mutation
    .input(ThreadRefInputSchema)
    .output(ThreadViewSchema)
    .mutation(({ ctx, input }) =>
      ctx.services.threads.resolve(input.threadId, ctx.caller, ctx.requestId),
    ),
  reopen: mutation
    .input(ThreadRefInputSchema)
    .output(ThreadViewSchema)
    .mutation(({ ctx, input }) =>
      ctx.services.threads.reopen(input.threadId, ctx.caller, ctx.requestId),
    ),
  editComment: mutation
    .input(CommentEditInputSchema)
    .output(ThreadViewSchema)
    .mutation(({ ctx, input }) =>
      ctx.services.threads.editComment(input, ctx.caller, ctx.requestId),
    ),
  deleteComment: mutation
    .input(CommentRefInputSchema)
    .output(ThreadViewSchema.nullable())
    .mutation(({ ctx, input }) =>
      ctx.services.threads.deleteComment(
        input.commentId,
        ctx.caller,
        ctx.requestId,
      ),
    ),
});

const feedbackRouter = t.router({
  claim: mutation
    .input(FeedbackClaimInputSchema)
    .output(FeedbackClaimResponseSchema)
    .mutation(({ ctx, input }) =>
      ctx.services.feedback.claim(input, ctx.caller, ctx.requestId),
    ),
  ack: mutation
    .input(FeedbackAckInputSchema)
    .output(FeedbackAckOutputSchema)
    .mutation(({ ctx, input }) =>
      ctx.services.feedback.ack(input.commentIds, ctx.caller, ctx.requestId),
    ),
  pending: procedure
    .input(FeedbackPendingInputSchema)
    .output(FeedbackPendingOutputSchema)
    .query(({ ctx, input }) =>
      ctx.services.feedback.pending(input, ctx.caller),
    ),
  redeliver: mutation
    .input(FeedbackRedeliverInputSchema)
    .output(Ok)
    .mutation(({ ctx, input }) =>
      ctx.services.feedback.redeliver(
        input.commentId,
        ctx.caller,
        ctx.requestId,
      ),
    ),
  waiters: procedure
    .input(FeedbackWaitersInputSchema)
    .output(FeedbackWaitersOutputSchema)
    .query(({ ctx, input }) => ctx.services.waitersView.list(input)),
});

const inboxRouter = t.router({
  list: procedure
    .output(InboxListOutputSchema)
    .query(async ({ ctx }) => ({ boards: await ctx.services.inbox.list() })),
});

const eventsRouter = t.router({
  /** Cursor-paginated change history, newest first. */
  list: procedure
    .input(EventListInputSchema)
    .output(EventListOutputSchema)
    .query(({ ctx, input }) => ctx.services.events.list(input)),
  /**
   * The UI's live changes: `resync` on every (re)connect, then a message per
   * committed change. Ids and counters only; the UI refetches on each.
   */
  live: procedure
    .input(LiveEventsInputSchema)
    .subscription(async function* live({ ctx, input, signal }) {
      if (ctx.live === undefined) throw new TRPCError({ code: "NOT_FOUND" });
      try {
        yield* liveEvents(
          ctx.live,
          input.board,
          signal ?? new AbortController().signal,
        );
      } catch (error) {
        throw error instanceof ArtifactsError ? trpcErrorOf(error) : error;
      }
    }),
});

/** Internal host only: called by the hourly Temporal schedule. */
const maintenanceRouter = t.router({
  cleanup: internalProcedure
    .output(MaintenanceCleanupOutputSchema)
    .mutation(({ ctx }) => ctx.services.maintenance.cleanup()),
});

const workbooksRouter = t.router({
  create: mutation
    .input(WorkbookCreateInputSchema)
    .output(WorkbookViewSchema)
    .mutation(({ ctx, input }) =>
      ctx.services.workbooks.create(input, {
        actor: ctx.caller,
        requestId: ctx.requestId,
      }),
    ),
  read: procedure
    .input(WorkbookReadInputSchema)
    .output(WorkbookViewSchema)
    .query(({ ctx, input }) => ctx.services.workbooks.read(input)),
  applyOps: mutation
    .input(WorkbookApplyInputSchema)
    .output(WorkbookViewSchema)
    .mutation(({ ctx, input }) =>
      ctx.services.workbooks.applyOps(input, {
        actor: ctx.caller,
        requestId: ctx.requestId,
      }),
    ),
  requestInput: mutation
    .input(WorkbookRequestInputSchema)
    .output(WorkbookInputRequestSchema)
    .mutation(({ ctx, input }) =>
      ctx.services.workbooks.requestInput(input, {
        actor: ctx.caller,
        requestId: ctx.requestId,
      }),
    ),
  submit: mutation
    .input(WorkbookSubmitInputSchema)
    .output(WorkbookInputRequestSchema)
    .mutation(({ ctx, input }) =>
      ctx.services.workbooks.submit(input, {
        actor: ctx.caller,
        requestId: ctx.requestId,
      }),
    ),
});

export const appRouter = t.router({
  boards: boardsRouter,
  artifacts: artifactsRouter,
  state: stateRouter,
  versions: versionsRouter,
  threads: threadsRouter,
  feedback: feedbackRouter,
  inbox: inboxRouter,
  events: eventsRouter,
  maintenance: maintenanceRouter,
  workbooks: workbooksRouter,
});
export type AppRouter = typeof appRouter;
