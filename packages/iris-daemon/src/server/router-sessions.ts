import {
  AnswerQuestionInputSchema,
  RespondPlanInputSchema,
  StreamRepairReportSchema,
} from "@shepherdjerred/iris-protocol/interactive";
import {
  CreateTopicInputSchema,
  ModelTierSchema,
  ResearchModeSchema,
  SessionReasoningEffortSchema,
  SetSessionTagsInputSchema,
  type CreateTopicInput,
  type SessionMeta,
} from "@shepherdjerred/iris-protocol/sessions";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  ForkTopicInputSchema,
  forkTopicFromMessage,
} from "#src/server/fork-topic.ts";
import {
  irisTrpc,
  requireSession,
  type IrisRouterContext,
} from "#src/server/router-helpers.ts";
import {
  ScratchNotFoundError,
  ScratchPathError,
  listScratchFiles,
  readScratchFile,
} from "#src/store/scratch-files.ts";

const t = irisTrpc;

function requireTopicSession(
  store: IrisRouterContext["store"],
  sessionId: string,
  homeErrorMessage: string,
): SessionMeta {
  const meta = requireSession(store, sessionId);
  if (meta.kind !== "topic") {
    throw new TRPCError({ code: "BAD_REQUEST", message: homeErrorMessage });
  }
  return meta;
}

async function createTopicWithPromotion(
  ctx: Pick<IrisRouterContext, "config" | "store">,
  input: CreateTopicInput,
): Promise<SessionMeta> {
  const tier = input.modelTier ?? "deep";
  const modelId =
    input.modelId ??
    (tier === "fast"
      ? ctx.config.defaultFastModel
      : ctx.config.defaultDeepModel);
  const session = await ctx.store.createTopic({
    title: input.title ?? "New Chat",
    modelId,
    modelTier: tier,
    ephemeral: input.ephemeral,
  });
  if (
    input.promotedFromMessageId !== undefined &&
    ctx.store.getSession("home") !== null
  ) {
    await ctx.store.appendEvent({
      seq: ctx.store.nextSeq("home"),
      eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
      sessionId: "home",
      timestamp: new Date().toISOString(),
      type: "message_metadata",
      messageId: input.promotedFromMessageId,
      metadata: {
        promotedToSessionId: session.id,
        promotedToTitle: session.title,
      },
    });
  }
  return session;
}

export function createSessionMetaWriteRouter() {
  return {
    createTopic: t.procedure
      .input(CreateTopicInputSchema)
      .mutation(({ ctx, input }) => createTopicWithPromotion(ctx, input)),

    reportStreamRepair: t.procedure
      .input(
        StreamRepairReportSchema.extend({
          tabs: z.number().int().nonnegative().nullable(),
          userAgent: z.string().max(400),
        }),
      )
      .mutation(({ input }) => {
        process.stderr.write(
          `${JSON.stringify({ event: "stream_repair", at: new Date().toISOString(), ...input })}\n`,
        );
      }),

    setModel: t.procedure
      .input(
        z.object({
          sessionId: z.string().min(1),
          modelId: z.string().min(1),
          modelTier: ModelTierSchema.optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const meta = requireSession(ctx.store, input.sessionId);
        const updated = {
          ...meta,
          modelId: input.modelId,
          modelTier: input.modelTier ?? meta.modelTier,
          updatedAt: new Date().toISOString(),
        };
        await ctx.store.saveSessionMeta(updated);
        return updated;
      }),

    markRead: t.procedure
      .input(
        z.object({
          sessionId: z.string().min(1),
          lastReadSeq: z.number().int().nonnegative(),
          unreadCount: z.number().int().nonnegative().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const meta = requireSession(ctx.store, input.sessionId);
        const updated = {
          ...meta,
          lastReadSeq: input.lastReadSeq,
          unreadCount: input.unreadCount ?? 0,
        };
        await ctx.store.saveSessionMeta(updated);
        return updated;
      }),

    rename: t.procedure
      .input(
        z.object({
          sessionId: z.string().min(1),
          title: z.string().trim().min(1).max(120),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const meta = requireSession(ctx.store, input.sessionId);
        const updated = {
          ...meta,
          title: input.title,
          updatedAt: new Date().toISOString(),
        };
        await ctx.store.saveSessionMeta(updated);
        return updated;
      }),

    setPinned: t.procedure
      .input(z.object({ sessionId: z.string().min(1), pinned: z.boolean() }))
      .mutation(async ({ ctx, input }) => {
        const meta = requireTopicSession(
          ctx.store,
          input.sessionId,
          "Home session is always pinned",
        );
        const updated = {
          ...meta,
          pinned: input.pinned,
          archivedAt: input.pinned ? null : meta.archivedAt,
        };
        await ctx.store.saveSessionMeta(updated);
        return updated;
      }),

    setArchived: t.procedure
      .input(z.object({ sessionId: z.string().min(1), archived: z.boolean() }))
      .mutation(async ({ ctx, input }) => {
        const meta = requireTopicSession(
          ctx.store,
          input.sessionId,
          "Home session cannot be archived",
        );
        const now = new Date().toISOString();
        const updated = {
          ...meta,
          archivedAt: input.archived ? now : null,
          pinned: input.archived ? false : meta.pinned,
        };
        await ctx.store.saveSessionMeta(updated);
        return updated;
      }),

    delete: t.procedure
      .input(z.object({ sessionId: z.string().min(1) }))
      .mutation(async ({ ctx, input }) => {
        requireTopicSession(
          ctx.store,
          input.sessionId,
          "Home session cannot be deleted",
        );
        ctx.runner.abortSession(input.sessionId);
        return { deleted: await ctx.store.deleteTopic(input.sessionId) };
      }),

    setPreferences: t.procedure
      .input(
        z.object({
          sessionId: z.string().min(1),
          reasoningEffort: SessionReasoningEffortSchema.optional(),
          researchMode: ResearchModeSchema.optional(),
          webSearchEnabled: z.boolean().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const meta = requireSession(ctx.store, input.sessionId);
        const updated = {
          ...meta,
          ...(input.reasoningEffort === undefined
            ? {}
            : { reasoningEffort: input.reasoningEffort }),
          ...(input.researchMode === undefined
            ? {}
            : { researchMode: input.researchMode }),
          ...(input.webSearchEnabled === undefined
            ? {}
            : { webSearchEnabled: input.webSearchEnabled }),
          updatedAt: new Date().toISOString(),
        };
        await ctx.store.saveSessionMeta(updated);
        return updated;
      }),

    forkTopic: t.procedure
      .input(ForkTopicInputSchema)
      .mutation(({ ctx, input }) => forkTopicFromMessage(ctx.store, input)),

    answerQuestion: t.procedure
      .input(AnswerQuestionInputSchema)
      .mutation(({ ctx, input }) => {
        requireSession(ctx.store, input.sessionId);
        return ctx.runner.interactive.answerQuestion(ctx.store, input);
      }),

    respondPlan: t.procedure
      .input(RespondPlanInputSchema)
      .mutation(({ ctx, input }) => {
        requireSession(ctx.store, input.sessionId);
        return ctx.runner.interactive.respondPlan(ctx.store, input);
      }),

    setTags: t.procedure
      .input(SetSessionTagsInputSchema)
      .mutation(async ({ ctx, input }) => {
        const meta = requireSession(ctx.store, input.sessionId);
        const uniqueIds = [...new Set(input.tagIds)].filter((id) =>
          ctx.store.tags.has(id),
        );
        const updated = { ...meta, tagIds: uniqueIds };
        await ctx.store.saveSessionMeta(updated);
        return updated;
      }),
  };
}

export function createSessionScratchRouter() {
  return {
    listScratchFiles: t.procedure
      .input(z.object({ sessionId: z.string().min(1) }))
      .query(async ({ ctx, input }) => {
        const meta = requireSession(ctx.store, input.sessionId);
        const files = await listScratchFiles(
          ctx.store.getSessionScratchDir(meta.id),
        );
        return { files };
      }),

    readScratchFile: t.procedure
      .input(
        z.object({
          sessionId: z.string().min(1),
          relativePath: z.string().min(1).max(500),
        }),
      )
      .query(async ({ ctx, input }) => {
        const meta = requireSession(ctx.store, input.sessionId);
        try {
          return await readScratchFile(
            ctx.store.getSessionScratchDir(meta.id),
            input.relativePath,
          );
        } catch (error) {
          if (error instanceof ScratchPathError) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: error.message,
            });
          }
          if (error instanceof ScratchNotFoundError) {
            throw new TRPCError({
              code: "NOT_FOUND",
              message: error.message,
            });
          }
          throw error;
        }
      }),
  };
}
