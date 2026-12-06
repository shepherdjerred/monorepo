import { initTRPC } from "@trpc/server";
import { z } from "zod";
import type { LedgerDelta } from "#engine/types/ledger.ts";
import type { ViewerGameState } from "#engine/types/projection.ts";
import type { ScytheNotifier } from "#server/notifications.ts";
import type { ScytheRepository } from "#server/repo-types.ts";
import {
  CreateGameRequestSchema,
  JoinGameRequestSchema,
  ReplayStateRequestSchema,
  SubmitCommandRequestSchema,
  UndoRequestSchema,
  type AssetManifest,
  type GameSummary,
  type SessionInfo,
} from "#shared/contract.ts";

export type TrpcContext = {
  readonly repo: ScytheRepository;
  readonly assetsDir?: string | undefined;
  readonly loadManifest?: () => Promise<AssetManifest>;
  readonly notifier: ScytheNotifier;
  readonly session: SessionInfo;
  readonly hotseatSeatOverride: number | null;
  readonly setSessionCookie: (session: SessionInfo) => void;
};

const PROCEDURAL_MANIFEST: AssetManifest = {
  mode: "procedural",
  assets: {},
};

const t = initTRPC.context<TrpcContext>().create({
  allowOutsideOfServer: true,
});

export const router = t.router;
export const publicProcedure = t.procedure;

async function notifyAfterCommand(params: {
  readonly notifier: ScytheNotifier;
  readonly summary: GameSummary;
  readonly view: ViewerGameState;
  readonly deltas: readonly LedgerDelta[];
  readonly forceTurnNotify?: boolean;
}): Promise<void> {
  const { notifier, summary, view, deltas, forceTurnNotify } = params;
  if (summary.status === "FINISHED") {
    await notifier.notify({
      gameId: summary.id,
      inviteCode: summary.inviteCode,
      event: "game_finished",
      activeSeats: summary.activeSeats,
      roundNumber: summary.roundNumber,
      seq: view.seq,
    });
  } else if (view.turn.activeCombat?.stage === "sealed_bid") {
    await notifier.notify({
      gameId: summary.id,
      inviteCode: summary.inviteCode,
      event: "combat_bid_needed",
      activeSeats: summary.activeSeats,
      roundNumber: summary.roundNumber,
      seq: view.seq,
    });
  } else if (
    forceTurnNotify === true ||
    deltas.some((d) => d.kind === "turn")
  ) {
    await notifier.notify({
      gameId: summary.id,
      inviteCode: summary.inviteCode,
      event: "turn_changed",
      activeSeats: summary.activeSeats,
      roundNumber: summary.roundNumber,
      seq: view.seq,
    });
  }
}

export const appRouter = router({
  games: router({
    list: publicProcedure.query(async ({ ctx }) => ({
      games: await ctx.repo.listGames(),
    })),

    create: publicProcedure
      .input(CreateGameRequestSchema)
      .mutation(async ({ ctx, input }) => {
        const nextSession: SessionInfo = {
          playerId: ctx.session.playerId,
          displayName: input.hostDisplayName,
        };
        ctx.setSessionCookie(nextSession);
        const result = await ctx.repo.createGame({
          ...input,
          playerId: ctx.session.playerId,
        });
        if (result.game.status !== "LOBBY") {
          await ctx.notifier.notify({
            gameId: result.game.id,
            inviteCode: result.game.inviteCode,
            event: "game_started",
            activeSeats: result.game.activeSeats,
            roundNumber: result.game.roundNumber,
            seq: result.view?.seq ?? 0,
          });
        }
        return { ...result, gameId: result.game.id, session: nextSession };
      }),

    join: publicProcedure
      .input(JoinGameRequestSchema)
      .mutation(async ({ ctx, input }) => {
        const nextSession: SessionInfo = {
          playerId: ctx.session.playerId,
          displayName: input.displayName,
        };
        ctx.setSessionCookie(nextSession);
        const result = await ctx.repo.joinGame({
          ...input,
          playerId: ctx.session.playerId,
        });
        if (result.game.status !== "LOBBY") {
          await ctx.notifier.notify({
            gameId: result.game.id,
            inviteCode: result.game.inviteCode,
            event: "game_started",
            activeSeats: result.game.activeSeats,
            roundNumber: result.game.roundNumber,
            seq: result.view?.seq ?? 0,
          });
        }
        return { ...result, gameId: result.game.id, session: nextSession };
      }),

    getView: publicProcedure
      .input(z.object({ gameId: z.string().min(1) }))
      .query(async ({ ctx, input }) => {
        const result = await ctx.repo.getGame({
          gameId: input.gameId,
          playerId: ctx.session.playerId,
          hotseatSeatOverride: ctx.hotseatSeatOverride,
        });
        return { ...result, session: ctx.session };
      }),

    submitCommand: publicProcedure
      .input(SubmitCommandRequestSchema)
      .mutation(async ({ ctx, input }) => {
        const result = await ctx.repo.submitCommand({
          ...input,
          playerId: ctx.session.playerId,
          hotseatSeatOverride: ctx.hotseatSeatOverride,
        });
        await notifyAfterCommand({
          notifier: ctx.notifier,
          summary: result.summary,
          view: result.view,
          deltas: result.deltas,
          forceTurnNotify:
            input.command.type === "END_TURN" ||
            input.command.type === "HAND_OFF_OVERLAP" ||
            input.command.type === "PLACE_AUCTION_BID",
        });
        return result;
      }),

    stepAi: publicProcedure
      .input(
        z.object({
          gameId: z.string().min(1),
          expectedVersion: z.number().int().min(0),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const result = await ctx.repo.stepAi(input);
        if (result.stepped) {
          await notifyAfterCommand({
            notifier: ctx.notifier,
            summary: result.summary,
            view: result.view,
            deltas: result.deltas,
          });
        }
        return result;
      }),

    undo: publicProcedure.input(UndoRequestSchema).mutation(({ ctx, input }) =>
      ctx.repo.undoGame({
        ...input,
        playerId: ctx.session.playerId,
        hotseatSeatOverride: ctx.hotseatSeatOverride,
      }),
    ),

    getLedger: publicProcedure
      .input(z.object({ gameId: z.string().min(1) }))
      .query(({ ctx, input }) => ctx.repo.getLedger({ gameId: input.gameId })),

    getReplayState: publicProcedure
      .input(ReplayStateRequestSchema)
      .query(({ ctx, input }) =>
        ctx.repo.getReplayState({
          gameId: input.gameId,
          targetSeq: input.targetSeq,
          playerId: ctx.session.playerId,
          hotseatSeatOverride: ctx.hotseatSeatOverride,
        }),
      ),
  }),

  assets: router({
    manifest: publicProcedure.query(async ({ ctx }) =>
      ctx.loadManifest === undefined
        ? PROCEDURAL_MANIFEST
        : await ctx.loadManifest(),
    ),
  }),
});

export type AppRouter = typeof appRouter;
