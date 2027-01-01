import { initTRPC, TRPCError } from "@trpc/server";
import { NewChange, PlayerId } from "#account/contract.ts";
import { z } from "zod";
import { accepts, webCategories, webSettings } from "./catalog.ts";
import type { ChangeQueue } from "./change-queue.ts";
import type { Connections, Exchange } from "./connections.ts";

/** Whether something broke. tRPC wraps that; our own refusals wrap nothing. */
export function isUnexpected({ code, cause }: TRPCError): boolean {
  return code === "INTERNAL_SERVER_ERROR" && cause !== undefined;
}

const rpc = initTRPC
  .context<{
    playerId: string | null;
    queue: ChangeQueue;
    connections: Connections;
    exchange: Exchange;
  }>()
  .create({
    isDev: false,
    // Its own words could name a table or a file. The server reports them.
    errorFormatter: ({ shape, error }) =>
      isUnexpected(error)
        ? { ...shape, message: "Something went wrong. Try again." }
        : shape,
  });
const signedIn = rpc.procedure.use(({ ctx, next }) => {
  if (ctx.playerId === null) throw new TRPCError({ code: "UNAUTHORIZED" });
  return next({ ctx: { ...ctx, playerId: ctx.playerId } });
});

/** The forum has procedures of its own, because it has a switch of its own. */
const ConnectionInput = z.strictObject({
  kind: z.enum(["minecraft", "discord"]),
});

function requirePlayer(session: string, requested: string): void {
  if (session !== requested) throw new TRPCError({ code: "UNAUTHORIZED" });
}

type RequestResult =
  | { status: "sent"; id: string }
  | { status: "refused"; code: "BAD_REQUEST" | "CONFLICT"; reason: string };

/** Queues one change for the game, unless it can't be made. */
function request(
  queue: ChangeQueue,
  playerId: string,
  change: NewChange,
): RequestResult {
  const definition = webSettings.get(change.key);
  if (definition === undefined || !accepts(definition, change.value))
    return {
      status: "refused",
      code: "BAD_REQUEST",
      reason: "Choose a valid value for this setting.",
    };
  const id = queue.store.enqueue(playerId, change);
  return id === null
    ? {
        status: "refused",
        code: "CONFLICT",
        reason:
          "This setting is unavailable. Check your settings in Minecraft.",
      }
    : { status: "sent", id };
}

/** What became of one change in a save. */
type SaveResult =
  | { key: string; status: "sent"; id: string }
  | { key: string; status: "refused"; reason: string };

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
      const result = request(ctx.queue, ctx.playerId, input);
      if (result.status === "refused")
        throw new TRPCError({ code: result.code, message: result.reason });
      const { id } = result;
      ctx.queue.wake();
      return { id };
    }),
  /**
   * Asks for several changes at once. A refused one says why, and the others
   * still go to the game. If saving breaks, none of them does.
   */
  saveSettings: signedIn
    .input(
      z.strictObject({
        playerId: PlayerId,
        changes: z
          .array(NewChange)
          .min(1)
          .max(webSettings.size)
          .refine(
            (changes) =>
              new Set(changes.map(({ key }) => key)).size === changes.length,
            "Change each setting once.",
          ),
      }),
    )
    .mutation(({ ctx, input }): SaveResult[] => {
      requirePlayer(ctx.playerId, input.playerId);
      const results = ctx.queue.store.together(() =>
        input.changes.map((change): SaveResult => {
          const result = request(ctx.queue, ctx.playerId, change);
          return result.status === "sent"
            ? { key: change.key, status: "sent", id: result.id }
            : { key: change.key, status: "refused", reason: result.reason };
        }),
      );
      ctx.queue.wake();
      return results;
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
      ctx.connections.startSignIn(ctx.exchange, "discord"),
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
        ctx.connections.prove(ctx.exchange, "discord"),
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
      recent: rpc.procedure.query(({ ctx }) =>
        ctx.connections.recentChanges(ctx.exchange),
      ),
      signOutEverywhere: rpc.procedure.mutation(({ ctx }) =>
        ctx.connections.signOutEverywhere(ctx.exchange),
      ),
      cancel: rpc.procedure.mutation(({ ctx }) => {
        ctx.connections.cancel(ctx.exchange);
      }),
    }),
  }),
);

/** Served instead of `connectedAccountRouter` while the forum can be used. */
export const forumAccountRouter = rpc.mergeRouters(
  connectedAccountRouter,
  rpc.router({
    forum: rpc.router({
      startSignIn: rpc.procedure.mutation(({ ctx }) =>
        ctx.connections.startSignIn(ctx.exchange, "forum"),
      ),
      startLink: rpc.procedure.mutation(({ ctx }) =>
        ctx.connections.start(ctx.exchange, "link", "forum"),
      ),
      startUnlink: rpc.procedure.mutation(({ ctx }) =>
        ctx.connections.start(ctx.exchange, "unlink", "forum"),
      ),
      /** Adds the forum user signed in on the forum to the change under way. */
      prove: rpc.procedure.mutation(({ ctx }) =>
        ctx.connections.prove(ctx.exchange, "forum"),
      ),
      /** Takes a forum user off its account, for someone who can't sign in to it. */
      startRemoval: rpc.procedure.mutation(({ ctx }) =>
        ctx.connections.startForumRemoval(ctx.exchange),
      ),
      removal: rpc.procedure.query(({ ctx }) =>
        ctx.connections.forumRemoval(ctx.exchange),
      ),
      /** `id` names what the person was shown. */
      confirmRemoval: rpc.procedure
        .input(z.strictObject({ id: z.string().max(64) }))
        .mutation(({ ctx, input }) =>
          ctx.connections.confirmForumRemoval(ctx.exchange, input.id),
        ),
      cancelRemoval: rpc.procedure.mutation(({ ctx }) => {
        ctx.connections.cancelForumRemoval(ctx.exchange);
      }),
    }),
  }),
);
export type ForumAccountRouter = typeof forumAccountRouter;
