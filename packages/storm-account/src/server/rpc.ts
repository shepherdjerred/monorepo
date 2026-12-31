import { initTRPC, TRPCError } from "@trpc/server";
import { NewChange, PlayerId } from "#account/contract.ts";
import { z } from "zod";
import { accepts, webCategories, webSettings } from "./catalog.ts";
import type { ChangeQueue } from "./change-queue.ts";
import type { Connections } from "./connections.ts";

const rpc = initTRPC
  .context<{
    playerId: string | null;
    queue: ChangeQueue;
    connections: Connections;
    /** Headers for the response, to set cookies on. */
    headers: Headers;
  }>()
  .create({ isDev: false });
const signedIn = rpc.procedure.use(({ ctx, next }) => {
  if (ctx.playerId === null) throw new TRPCError({ code: "UNAUTHORIZED" });
  return next({ ctx: { ...ctx, playerId: ctx.playerId } });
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
      ctx.connections.startSignIn(ctx.headers),
    ),
  }),
);
export type ConnectedAccountRouter = typeof connectedAccountRouter;
