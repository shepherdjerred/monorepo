import { initTRPC, TRPCError } from "@trpc/server";
import { NewChange, PlayerId } from "#account/contract.ts";
import { z } from "zod";
import { accepts, webCategories, webSettings } from "./catalog.ts";
import type { ChangeQueue } from "./change-queue.ts";
import type { Connections, Exchange } from "./connections.ts";

const rpc = initTRPC
  .context<{
    playerId: string | null;
    queue: ChangeQueue;
    connections: Connections;
    exchange: Exchange;
  }>()
  .create({ isDev: false });
const signedIn = rpc.procedure.use(({ ctx, next }) => {
  if (ctx.playerId === null) throw new TRPCError({ code: "UNAUTHORIZED" });
  return next({ ctx: { ...ctx, playerId: ctx.playerId } });
});

/** Forum accounts cannot be proven yet, so they are not accepted here. */
const ConnectionInput = z.strictObject({
  kind: z.enum(["minecraft", "discord"]),
});

function requirePlayer(session: string, requested: string): void {
  if (session !== requested) throw new TRPCError({ code: "UNAUTHORIZED" });
}

export const accountRouter = rpc.router({
  session: rpc.procedure.query(({ ctx }) => {
    if (ctx.playerId === null) return null;
    return {
      playerId: ctx.playerId,
      playerName: ctx.queue.store.snapshot(ctx.playerId)?.playerName ?? null,
    };
  }),
  settings: signedIn
    .input(z.strictObject({ playerId: PlayerId }))
    .query(({ ctx, input }) => {
      requirePlayer(ctx.playerId, input.playerId);
      const snapshot = ctx.queue.store.snapshot(ctx.playerId);
      return {
        synced: snapshot !== null,
        categories: webCategories,
        settings: snapshot?.settings ?? {},
        changes: ctx.queue.store.latest(ctx.playerId),
      };
    }),
  change: signedIn
    .input(NewChange.extend({ playerId: PlayerId }))
    .mutation(({ ctx, input }) => {
      requirePlayer(ctx.playerId, input.playerId);
      const definition = webSettings.get(input.key);
      if (definition === undefined || !accepts(definition, input.value)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Choose a valid value for this setting.",
        });
      }
      const id = ctx.queue.store.enqueue(ctx.playerId, input);
      if (id === null) {
        throw new TRPCError({
          code: "CONFLICT",
          message:
            "This setting is unavailable. Check your settings in Minecraft.",
        });
      }
      ctx.queue.wake();
      return { id };
    }),
});

export type AccountRouter = typeof accountRouter;

/**
 * Served instead of `accountRouter` while other sign-in methods are on. While
 * they are off, these procedures are as unknown as any made-up name.
 */
export const connectedAccountRouter = rpc.mergeRouters(
  accountRouter,
  rpc.router({
    startDiscordSignIn: rpc.procedure.mutation(({ ctx }) =>
      ctx.connections.startSignIn(ctx.exchange),
    ),
    /**
     * A change takes a start, a proof of a method already on the account, a
     * proof of the new one when linking, and a confirmation. Players prove
     * themselves with a link from the game.
     */
    connections: rpc.router({
      list: rpc.procedure.query(({ ctx }) =>
        ctx.connections.overview(ctx.exchange),
      ),
      startLink: rpc.procedure
        .input(ConnectionInput)
        .mutation(({ ctx, input }) =>
          ctx.connections.start(ctx.exchange, "link", input.kind),
        ),
      startUnlink: rpc.procedure
        .input(ConnectionInput)
        .mutation(({ ctx, input }) =>
          ctx.connections.start(ctx.exchange, "unlink", input.kind),
        ),
      proveWithDiscord: rpc.procedure.mutation(({ ctx }) =>
        ctx.connections.proveWithDiscord(ctx.exchange),
      ),
      pending: rpc.procedure.query(({ ctx }) =>
        ctx.connections.pending(ctx.exchange),
      ),
      /** `previewId` names what the person was shown. */
      confirm: rpc.procedure
        .input(z.strictObject({ previewId: z.string().max(64) }))
        .mutation(({ ctx, input }) =>
          ctx.connections.confirm(ctx.exchange, input.previewId),
        ),
      cancel: rpc.procedure.mutation(({ ctx }) => {
        ctx.connections.cancel(ctx.exchange);
      }),
    }),
  }),
);
export type ConnectedAccountRouter = typeof connectedAccountRouter;
