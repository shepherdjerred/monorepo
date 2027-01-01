import type { IrisMessage } from "@shepherdjerred/iris-protocol/messages";
import type { SendMessageInput } from "@shepherdjerred/iris-protocol/sessions";
import { TRPCError } from "@trpc/server";
import { assertModelProviderAllowed } from "#src/brain/gateway-billing.ts";
import {
  type IrisRouterContext,
  requireSession,
  updateTopicMetaOnSend,
} from "#src/server/router-helpers.ts";
import { buildUserMessageParts } from "#src/store/message-parts.ts";

type SendContext = Pick<IrisRouterContext, "config" | "runner" | "store">;

export function checkShareDestination(
  ctx: SendContext,
  sessionId: string,
  expectedStreamId: string | null,
) {
  const meta = requireSession(ctx.store, sessionId);
  if (meta.archivedAt !== null) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Session archived" });
  }
  if (
    (ctx.runner.getActiveRunInfo(sessionId)?.streamId ?? null) !==
    expectedStreamId
  ) {
    throw new TRPCError({
      code: "CONFLICT",
      message: "The active conversation changed. Choose a destination again.",
    });
  }
  return meta;
}

export function sendSessionMessage(
  ctx: SendContext,
  input: SendMessageInput,
  expectedStreamId?: string | null,
) {
  return ctx.runner.withTurnStart(input.sessionId, async (start) => {
    const meta =
      expectedStreamId === undefined
        ? requireSession(ctx.store, input.sessionId)
        : checkShareDestination(ctx, input.sessionId, expectedStreamId);
    const activeRun = ctx.runner.getActiveRunInfo(meta.id);
    const rawAttachments = input.attachments ?? [];
    if (input.text.trim() === "" && rawAttachments.length === 0) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Message must include text or an attachment",
      });
    }

    if (activeRun !== null && input.steer) {
      const queued = await ctx.runner.enqueueSteer(meta.id, {
        id: input.clientTempId,
        text: input.text,
        attachments: rawAttachments,
        clientTempId: input.clientTempId,
        source: input.source,
      });
      if (!queued) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "The stream has already ended.",
        });
      }
      return {
        userMessage: null,
        assistantMessageId: activeRun.messageId,
        streamId: activeRun.streamId,
        steered: true,
      };
    }

    const effectiveModelId = input.modelId ?? meta.modelId;
    await assertModelProviderAllowed(ctx.config, effectiveModelId);

    const { messages } = await ctx.store.loadSessionState(meta.id);
    const inferredParent =
      input.parentMessageId === undefined
        ? (messages.at(-1)?.id ?? null)
        : input.parentMessageId;
    const now = new Date().toISOString();
    const userMsgId = `msg-${crypto.randomUUID().slice(0, 10)}`;

    const parts = await buildUserMessageParts({
      store: ctx.store,
      sessionId: meta.id,
      userMsgId,
      text: input.text,
      attachments: rawAttachments,
    });
    const seq = ctx.store.nextSeq(meta.id);

    const userMessage: IrisMessage = {
      id: userMsgId,
      localKey: input.clientTempId,
      clientTempId: input.clientTempId,
      sessionId: meta.id,
      parentMessageId: inferredParent,
      role: "user",
      source: input.source,
      status: "complete",
      createdAt: now,
      updatedAt: now,
      seq,
      parts,
    };
    await ctx.store.appendEvent({
      seq,
      eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
      sessionId: meta.id,
      timestamp: now,
      type: "message_created",
      message: userMessage,
    });

    const needsAutoTitle = meta.kind === "topic" && meta.title === "New Chat";
    const nextMeta = await updateTopicMetaOnSend({
      store: ctx.store,
      meta,
      text: input.text,
      attachments: rawAttachments,
      now,
      sentSeq: seq,
      source: input.source,
    });
    const run = await start({
      session: nextMeta,
      parentUserMessageId: userMsgId,
      modelId: input.modelId ?? meta.modelId,
    });
    if (needsAutoTitle) {
      ctx.runner.scheduleAutoTitle({
        sessionId: nextMeta.id,
        placeholderTitle: nextMeta.title,
        userText: input.text,
        attachments: rawAttachments,
      });
    }
    return {
      userMessage,
      assistantMessageId: run.messageId,
      streamId: run.streamId,
      steered: false,
    };
  });
}
