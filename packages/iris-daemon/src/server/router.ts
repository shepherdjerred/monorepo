import { ResolveApprovalInputSchema } from "@shepherdjerred/iris-protocol/approvals";
import {
  RegenerateInputSchema,
  SendMessageInputSchema,
  StopRunInputSchema,
} from "@shepherdjerred/iris-protocol/sessions";
import { z } from "zod";
import { getIrisBillingSummary } from "#src/brain/gateway-billing.ts";
import {
  readHeartbeatHistory,
  readHeartbeatStatus,
  runHeartbeatTick,
} from "#src/brain/heartbeat.ts";
import { defaultUnconfiguredPhotonStatus } from "#src/channels/photon/photon-config.ts";
import { listIrisModelCatalog } from "#src/config/models.ts";
import { listLiveBrowserTabs } from "#src/node/browser-live.ts";
import { detectMacOsPrompts } from "#src/node/macos-prompts.ts";
import { listIrisSkills } from "#src/node/skills-catalog.ts";
import {
  createDefaultSyncAppsDeps,
  ensureSyncApps,
  readSyncAppsStatus,
} from "#src/node/sync-apps.ts";
import { getVaultSummary } from "#src/node/vault-broker.ts";
import { fetchFirstPartyPreviews } from "#src/server/first-party-previews.ts";
import { createBrainRouter } from "#src/server/router-brain.ts";
import { createContextRouter } from "#src/server/router-context.ts";
import { irisTrpc, requireSession } from "#src/server/router-helpers.ts";
import { createLibraryRouter } from "#src/server/router-library.ts";
import { createPushRouter } from "#src/server/router-push.ts";
import {
  createSessionMetaWriteRouter,
  createSessionScratchRouter,
} from "#src/server/router-sessions.ts";
import { sendSessionMessage } from "#src/server/send-message.ts";

const t = irisTrpc;

function createSessionReadRouter() {
  return {
    list: t.procedure.query(async ({ ctx }) => {
      const pending = await ctx.broker.listPendingApprovals();
      const pendingBySession = new Map<string, number>();
      for (const req of pending) {
        pendingBySession.set(
          req.sessionId,
          (pendingBySession.get(req.sessionId) ?? 0) + 1,
        );
      }
      return ctx.store.listSessions().map((session) => ({
        ...session,
        activeStreamId: ctx.runner.getActiveStreamId(session.id),
        pendingApprovalCount: pendingBySession.get(session.id) ?? 0,
      }));
    }),
    search: t.procedure
      .input(
        z.object({
          query: z.string().trim().min(1).max(200),
          includeArchived: z.boolean().default(false),
          limit: z.number().int().min(1).max(50).default(20),
        }),
      )
      .query(({ ctx, input }) => {
        const sessionsById = new Map(
          ctx.store.listSessions().map((session) => [session.id, session]),
        );
        return {
          hits: ctx.store.search.search({
            query: input.query,
            includeArchived: input.includeArchived,
            limit: input.limit,
            sessionsById,
          }),
        };
      }),
    get: t.procedure
      .input(z.object({ sessionId: z.string().min(1) }))
      .query(async ({ ctx, input }) => {
        const meta = requireSession(ctx.store, input.sessionId);
        const [{ messages, highestSeq, researchWorkers }, plan] =
          await Promise.all([
            ctx.store.loadSessionState(input.sessionId),
            ctx.runner.interactive.readPersistedPlan(
              ctx.store.getSessionDir(meta.id),
            ),
          ]);
        return {
          session: {
            ...meta,
            activeStreamId: ctx.runner.getActiveStreamId(meta.id),
          },
          messages,
          highestSeq,
          queuedSteers: ctx.runner.getQueuedSteers(meta.id),
          pendingQuestion: ctx.runner.interactive.getPendingQuestion(meta.id),
          plan,
          researchWorkers,
        };
      }),
    outputBlob: t.procedure
      .input(
        z.object({
          sessionId: z.string().min(1),
          blobRef: z.string().min(1),
        }),
      )
      .query(async ({ ctx, input }) => ({
        content: await ctx.store.readOutputBlob(input.sessionId, input.blobRef),
      })),
  };
}

function createSessionTurnWriteRouter() {
  return {
    sendMessage: t.procedure
      .input(SendMessageInputSchema)
      .mutation(({ ctx, input }) => sendSessionMessage(ctx, input)),

    regenerate: t.procedure
      .input(RegenerateInputSchema)
      .mutation(async ({ ctx, input }) => {
        const meta = requireSession(ctx.store, input.sessionId);
        return ctx.runner.startAssistantTurn({
          session: meta,
          parentUserMessageId: input.userMessageId,
          modelId: input.modelId ?? meta.modelId,
        });
      }),

    stop: t.procedure.input(StopRunInputSchema).mutation(({ ctx, input }) => ({
      stopped: ctx.runner.stopRun(input.sessionId, input.activeStreamId),
    })),

    cancelSteer: t.procedure
      .input(
        z.object({
          sessionId: z.string().min(1),
          steerId: z.string().min(1),
        }),
      )
      .mutation(async ({ ctx, input }) => ({
        cancelled: await ctx.runner.cancelSteer(input.sessionId, input.steerId),
      })),

    patchUiState: t.procedure
      .input(
        z.object({
          sessionId: z.string().min(1),
          messageId: z.string().min(1),
          widgetId: z.string().min(1),
          patch: z.record(z.string(), z.unknown()),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        await ctx.store.appendEvent({
          seq: ctx.store.nextSeq(input.sessionId),
          eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
          sessionId: input.sessionId,
          timestamp: new Date().toISOString(),
          type: "ui_state_patch",
          messageId: input.messageId,
          widgetId: input.widgetId,
          patch: input.patch,
        });
        return { ok: true };
      }),
  };
}

export function createIrisRouter() {
  return t.router({
    models: t.router({
      catalog: t.procedure.query(({ ctx }) => ({
        models: listIrisModelCatalog(),
        defaultDeepModel: ctx.config.defaultDeepModel,
        defaultFastModel: ctx.config.defaultFastModel,
      })),
    }),
    sessions: t.router({
      ...createSessionReadRouter(),
      ...createSessionMetaWriteRouter(),
      ...createSessionScratchRouter(),
      ...createSessionTurnWriteRouter(),
    }),
    context: createContextRouter(),
    approvals: t.router({
      listPending: t.procedure.query(({ ctx }) =>
        ctx.broker.listPendingApprovals(),
      ),
      listRules: t.procedure.query(({ ctx }) =>
        ctx.store.approvals.listPolicyRules(),
      ),
      resolve: t.procedure
        .input(ResolveApprovalInputSchema)
        .mutation(({ ctx, input }) =>
          ctx.broker.resolveApproval(input.approvalId, input.decision),
        ),
      revokeRule: t.procedure
        .input(z.object({ ruleId: z.string().min(1) }))
        .mutation(({ ctx, input }) => {
          ctx.store.approvals.revokePolicyRule(input.ruleId);
          return { ok: true };
        }),
    }),
    heartbeat: t.router({
      status: t.procedure.query(({ ctx }) => readHeartbeatStatus(ctx.config)),
      history: t.procedure
        .input(
          z
            .object({ limit: z.number().int().min(1).max(100).default(50) })
            .optional(),
        )
        .query(async ({ ctx, input }) => ({
          entries: await readHeartbeatHistory(ctx.config, input?.limit ?? 50),
        })),
      tick: t.procedure
        .input(z.object({ force: z.boolean().optional() }).optional())
        .mutation(({ ctx, input }) =>
          runHeartbeatTick({
            config: ctx.config,
            store: ctx.store,
            runner: ctx.runner,
            force: input?.force ?? false,
            trigger: "scheduled",
          }),
        ),
      runNow: t.procedure.mutation(({ ctx }) =>
        runHeartbeatTick({
          config: ctx.config,
          store: ctx.store,
          runner: ctx.runner,
          force: true,
          trigger: "manual",
        }),
      ),
    }),
    library: createLibraryRouter(),
    brain: createBrainRouter(),
    push: createPushRouter(),
    host: t.router({
      info: t.procedure.query(({ ctx }) => ({
        hostName: ctx.config.hostName,
        kvmEmbedUrl: ctx.config.kvmEmbedUrl || null,
        vaultUrl: ctx.config.vaultPublicUrl || null,
      })),
      vaultSummary: t.procedure.query(async ({ ctx }) => ({
        vaultUrl: ctx.config.vaultPublicUrl || null,
        summary: await getVaultSummary(ctx.config),
      })),
      billingSummary: t.procedure.query(({ ctx }) =>
        getIrisBillingSummary(ctx.config),
      ),
      previewLinks: t.procedure
        .input(z.object({ urls: z.array(z.url()).max(8) }))
        .query(({ input }) => fetchFirstPartyPreviews(input.urls)),
      macosPrompts: t.procedure.query(({ ctx }) => ({
        prompts: detectMacOsPrompts({ fixtureMode: ctx.config.fixtureMode }),
      })),
      listSkills: t.procedure.query(async ({ ctx }) => ({
        skills: await listIrisSkills(ctx.config.irisHome),
      })),
      photonStatus: t.procedure.query(
        ({ ctx }) =>
          ctx.getPhotonStatus?.() ?? defaultUnconfiguredPhotonStatus(),
      ),
      syncAppsStatus: t.procedure.query(({ ctx }) =>
        readSyncAppsStatus(ctx.config),
      ),
      syncAppsEnsure: t.procedure.mutation(({ ctx }) =>
        ensureSyncApps(createDefaultSyncAppsDeps(ctx.config.runDir)),
      ),
      browserLive: t.procedure.query(({ ctx }) =>
        listLiveBrowserTabs({ fixtureMode: ctx.config.fixtureMode }),
      ),
    }),
  });
}

export type IrisAppRouter = ReturnType<typeof createIrisRouter>;
