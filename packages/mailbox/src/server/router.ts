import { initTRPC, TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  assertMoveScope,
  InsufficientScopeError,
  type AuthenticatedConsumer,
} from "@shepherdjerred/mailbox/auth/scopes.ts";
import type {
  EventHub,
  MailboxActionLogRecord,
  MailboxEventRecord,
  MailboxFolderRecord,
  MailboxMessageRecord,
  MailboxStore,
  MarkAsSpamExecutor,
  MoveExecutor,
} from "@shepherdjerred/mailbox/sync/store-types.ts";
import { getNativeSpamFolder } from "@shepherdjerred/mailbox/transport/presets.ts";

export type MailboxTrpcContext = {
  readonly consumer: AuthenticatedConsumer | null;
  readonly store: MailboxStore;
  readonly eventHub: EventHub;
  readonly executeMove?: MoveExecutor | undefined;
  readonly executeMarkAsSpam?: MarkAsSpamExecutor | undefined;
};

const t = initTRPC.context<MailboxTrpcContext>().create();

const requireAuthenticated = t.middleware(({ ctx, next }) => {
  if (ctx.consumer === null) {
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: "Valid consumer bearer token required",
    });
  }
  return next({
    ctx: {
      ...ctx,
      consumer: ctx.consumer,
    },
  });
});

const requireMoveScope = requireAuthenticated.unstable_pipe(({ ctx, next }) => {
  try {
    assertMoveScope(ctx.consumer);
  } catch (error) {
    if (error instanceof InsufficientScopeError) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: error.message,
      });
    }
    throw error;
  }
  return next({ ctx });
});

const readProcedure = t.procedure.use(requireAuthenticated);
const moveProcedure = t.procedure.use(requireMoveScope);

function serializeFolder(folder: MailboxFolderRecord) {
  return {
    id: folder.id,
    accountId: folder.accountId,
    folderPath: folder.folderPath,
    watchMode: folder.watchMode,
    uidValidity: folder.uidValidity?.toString() ?? null,
    highestModSeq: folder.highestModSeq?.toString() ?? null,
    lastSeenUid: folder.lastSeenUid,
  };
}

function serializeMessage(message: MailboxMessageRecord) {
  return {
    id: message.id,
    accountId: message.accountId,
    stableKey: message.stableKey,
    folderId: message.folderId,
    folderPath: message.folderPath,
    currentUid: message.currentUid,
    s3RawKey: message.s3RawKey,
    subject: message.subject,
    fromAddress: message.fromAddress,
    toAddresses: [...message.toAddresses],
    receivedAt: message.receivedAt.toISOString(),
    excerptText: message.excerptText,
    replyTo: message.replyTo,
    returnPath: message.returnPath,
    deliveredTo: message.deliveredTo,
    inReplyTo: message.inReplyTo,
    referencesHeader: message.referencesHeader,
    authenticationResults: message.authenticationResults,
    listUnsubscribe: message.listUnsubscribe,
    listId: message.listId,
    xSpamHeadersJson: message.xSpamHeadersJson,
    contentSha256: message.contentSha256,
    eventSeq: message.eventSeq.toString(),
  };
}

export function serializeEvent(event: MailboxEventRecord) {
  return {
    eventSeq: event.eventSeq.toString(),
    kind: event.kind,
    accountId: event.accountId,
    messageId: event.messageId,
    fromFolderPath: event.fromFolderPath,
    toFolderPath: event.toFolderPath,
    createdAt: event.createdAt.toISOString(),
  };
}

function serializeActionLog(log: MailboxActionLogRecord) {
  return {
    id: log.id,
    idempotencyKey: log.idempotencyKey,
    accountId: log.accountId,
    messageId: log.messageId,
    previousFolder: log.previousFolder,
    targetFolder: log.targetFolder,
    reason: log.reason,
    undoAction: log.undoAction,
    actorConsumerId: log.actorConsumerId,
    appliedAt: log.appliedAt.toISOString(),
  };
}

async function defaultMoveExecutor(
  ctx: {
    readonly store: MailboxStore;
    readonly eventHub: EventHub;
  },
  params: {
    readonly idempotencyKey: string;
    readonly accountId: string;
    readonly messageId: string;
    readonly targetFolder: string;
    readonly reason: string;
    readonly actorConsumerId: string;
  },
): Promise<{
  readonly deduplicated: boolean;
  readonly actionLog: MailboxActionLogRecord;
}> {
  const existing = await ctx.store.findActionLogByIdempotencyKey(
    params.idempotencyKey,
  );
  if (existing !== undefined) {
    return { deduplicated: true, actionLog: existing };
  }

  const message = await ctx.store.getMessage(params.messageId);
  if (message === undefined || message.accountId !== params.accountId) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `Message ${params.messageId} not found in account ${params.accountId}`,
    });
  }

  const previousFolder = message.folderPath;
  const targetFolder = await ctx.store.getOrCreateFolder(
    params.accountId,
    params.targetFolder,
  );
  const moved = await ctx.store.moveMessageWithEvent({
    messageId: message.id,
    targetFolderId: targetFolder.id,
    targetFolderPath: targetFolder.folderPath,
    newUid: message.currentUid,
  });

  const actionLog = await ctx.store.createActionLog({
    idempotencyKey: params.idempotencyKey,
    accountId: params.accountId,
    messageId: message.id,
    previousFolder,
    targetFolder: params.targetFolder,
    reason: params.reason,
    undoAction: {
      type: "move",
      accountId: params.accountId,
      messageId: message.id,
      targetFolder: previousFolder,
    },
    actorConsumerId: params.actorConsumerId,
  });

  await ctx.eventHub.publish(moved.event);

  return { deduplicated: false, actionLog };
}

export const mailboxRouter = t.router({
  accounts: t.router({
    list: readProcedure.query(async ({ ctx }) => {
      return ctx.store.listAccounts();
    }),
  }),
  folders: t.router({
    list: readProcedure
      .input(z.object({ accountId: z.string().min(1).optional() }).optional())
      .query(async ({ ctx, input }) => {
        const folders = await ctx.store.listFolders(input?.accountId);
        return folders.map((folder) => serializeFolder(folder));
      }),
  }),
  messages: t.router({
    list: readProcedure
      .input(
        z
          .object({
            accountId: z.string().min(1).optional(),
            folderPath: z.string().min(1).optional(),
            limit: z.number().int().min(1).max(200).optional(),
          })
          .optional(),
      )
      .query(async ({ ctx, input }) => {
        const messages = await ctx.store.listMessages({
          accountId: input?.accountId,
          folderPath: input?.folderPath,
          limit: input?.limit,
        });
        return messages.map((message) => serializeMessage(message));
      }),
    get: readProcedure
      .input(z.object({ messageId: z.string().min(1) }))
      .query(async ({ ctx, input }) => {
        const message = await ctx.store.getMessage(input.messageId);
        if (message === undefined) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: `Message ${input.messageId} not found`,
          });
        }
        return serializeMessage(message);
      }),
  }),
  events: t.router({
    since: readProcedure
      .input(
        z.object({
          sinceEventSeq: z
            .string()
            .regex(/^\d+$/u, "sinceEventSeq must be a non-negative integer")
            .default("0"),
          limit: z.number().int().min(1).max(500).default(100),
        }),
      )
      .query(async ({ ctx, input }) => {
        const events = await ctx.store.listEventsSince(
          BigInt(input.sinceEventSeq),
          input.limit,
        );
        return events.map((event) => serializeEvent(event));
      }),
  }),
  actions: t.router({
    moveMessage: moveProcedure
      .input(
        z.object({
          idempotencyKey: z.string().min(1),
          accountId: z.string().min(1),
          messageId: z.string().min(1),
          targetFolder: z.string().min(1),
          reason: z.string().min(1),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const moveParams = {
          idempotencyKey: input.idempotencyKey,
          accountId: input.accountId,
          messageId: input.messageId,
          targetFolder: input.targetFolder,
          reason: input.reason,
          actorConsumerId: ctx.consumer.consumerId,
        };
        const result =
          ctx.executeMove === undefined
            ? await defaultMoveExecutor(ctx, moveParams)
            : await ctx.executeMove(moveParams);

        return {
          deduplicated: result.deduplicated,
          actionLog: serializeActionLog(result.actionLog),
        };
      }),
    markAsSpam: moveProcedure
      .input(
        z.object({
          idempotencyKey: z.string().min(1),
          accountId: z.string().min(1),
          messageId: z.string().min(1),
          reason: z.string().min(1),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const markParams = {
          idempotencyKey: input.idempotencyKey,
          accountId: input.accountId,
          messageId: input.messageId,
          reason: input.reason,
          actorConsumerId: ctx.consumer.consumerId,
        };
        if (ctx.executeMarkAsSpam !== undefined) {
          const result = await ctx.executeMarkAsSpam(markParams);
          return {
            deduplicated: result.deduplicated,
            actionLog: serializeActionLog(result.actionLog),
          };
        }
        const account = await ctx.store.getAccount(input.accountId);
        if (account === undefined) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: `Account ${input.accountId} not found`,
          });
        }
        const result = await defaultMoveExecutor(ctx, {
          ...markParams,
          targetFolder: getNativeSpamFolder(account.provider),
        });
        return {
          deduplicated: result.deduplicated,
          actionLog: serializeActionLog(result.actionLog),
        };
      }),
    listLog: readProcedure
      .input(
        z
          .object({
            accountId: z.string().min(1).optional(),
            limit: z.number().int().min(1).max(200).optional(),
          })
          .optional(),
      )
      .query(async ({ ctx, input }) => {
        const logs = await ctx.store.listActionLogs({
          accountId: input?.accountId,
          limit: input?.limit,
        });
        return logs.map((log) => serializeActionLog(log));
      }),
  }),
});

export type MailboxRouter = typeof mailboxRouter;
