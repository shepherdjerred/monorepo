import { resolveActiveBranch } from "@shepherdjerred/iris-protocol/branch";
import type { IrisMessage } from "@shepherdjerred/iris-protocol/messages";
import { z } from "zod";
import {
  clearSessionContext,
  compactSessionContextNow,
  inspectSessionContext,
  removeSessionContextEntries,
} from "#src/brain/context-edit.ts";
import { createIrisLlmRuntime } from "#src/brain/provider-options.ts";
import { irisTrpc, requireSession } from "#src/server/router-helpers.ts";
import type { FileSqliteSessionStore } from "#src/store/session-store.ts";

const t = irisTrpc;

async function emitContextUpdatedEvent(options: {
  readonly store: FileSqliteSessionStore;
  readonly sessionId: string;
  readonly action: "removed" | "cleared" | "compacted";
  readonly removedCount: number;
  readonly remainingCount: number;
  readonly estimatedTokens: number;
}): Promise<void> {
  await options.store.appendEvent({
    seq: options.store.nextSeq(options.sessionId),
    eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
    sessionId: options.sessionId,
    timestamp: new Date().toISOString(),
    type: "context_updated",
    action: options.action,
    removedCount: options.removedCount,
    remainingCount: options.remainingCount,
    estimatedTokens: options.estimatedTokens,
  });
}

async function loadBranchForSession(
  store: FileSqliteSessionStore,
  sessionId: string,
) {
  const meta = requireSession(store, sessionId);
  const { messages } = await store.loadSessionState(meta.id);
  const branchMessages = resolveActiveBranch(messages).map((e) => e.message);
  return { meta, sessionDir: store.getSessionDir(meta.id), branchMessages };
}

export function createContextRouter() {
  return t.router({
    inspect: t.procedure
      .input(z.object({ sessionId: z.string().min(1) }))
      .query(async ({ ctx, input }) => {
        const { meta, sessionDir, branchMessages } = await loadBranchForSession(
          ctx.store,
          input.sessionId,
        );
        return inspectSessionContext({
          sessionDir,
          branchMessages,
          modelId: meta.modelId,
        });
      }),

    remove: t.procedure
      .input(
        z.object({
          sessionId: z.string().min(1),
          indices: z.array(z.number().int().nonnegative()).optional(),
          messageIds: z.array(z.string().min(1)).optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const { meta, sessionDir, branchMessages } = await loadBranchForSession(
          ctx.store,
          input.sessionId,
        );
        const result = await removeSessionContextEntries({
          sessionDir,
          branchMessages,
          indices: input.indices,
          messageIds: input.messageIds,
        });
        await emitContextUpdatedEvent({
          store: ctx.store,
          sessionId: meta.id,
          action: "removed",
          ...result,
        });
        return result;
      }),

    clear: t.procedure
      .input(z.object({ sessionId: z.string().min(1) }))
      .mutation(async ({ ctx, input }) => {
        const { meta, sessionDir, branchMessages } = await loadBranchForSession(
          ctx.store,
          input.sessionId,
        );
        const result = await clearSessionContext({
          sessionDir,
          branchMessages,
        });

        const latestMsg = branchMessages.at(-1);
        if (latestMsg !== undefined && latestMsg.role !== "system") {
          const now = new Date().toISOString();
          const sysId = `sys-clear-${crypto.randomUUID().slice(0, 8)}`;
          const seq = ctx.store.nextSeq(meta.id);
          const dividerMessage: IrisMessage = {
            id: sysId,
            localKey: sysId,
            sessionId: meta.id,
            parentMessageId: latestMsg.id,
            role: "system",
            source: "web",
            status: "complete",
            createdAt: now,
            updatedAt: now,
            seq,
            parts: [
              {
                type: "text",
                partId: `txt-${sysId}`,
                text: "Context cleared — Iris starts fresh from here.",
                state: "done",
              },
            ],
          };
          await ctx.store.appendEvent({
            seq,
            eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
            sessionId: meta.id,
            timestamp: now,
            type: "message_created",
            message: dividerMessage,
          });
        }

        await emitContextUpdatedEvent({
          store: ctx.store,
          sessionId: meta.id,
          action: "cleared",
          ...result,
        });
        return result;
      }),

    compact: t.procedure
      .input(z.object({ sessionId: z.string().min(1) }))
      .mutation(async ({ ctx, input }) => {
        const { meta, sessionDir, branchMessages } = await loadBranchForSession(
          ctx.store,
          input.sessionId,
        );
        const llm =
          ctx.config.fixtureMode || ctx.config.llmGatewayApiKey === ""
            ? null
            : createIrisLlmRuntime(ctx.config);
        const result = await compactSessionContextNow({
          config: ctx.config,
          sessionDir,
          branchMessages,
          llm,
        });
        await emitContextUpdatedEvent({
          store: ctx.store,
          sessionId: meta.id,
          action: "compacted",
          ...result,
        });
        return result;
      }),
  });
}
