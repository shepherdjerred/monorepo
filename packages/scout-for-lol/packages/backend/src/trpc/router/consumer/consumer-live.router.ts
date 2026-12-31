import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { DiscordGuildIdSchema, type DiscordGuildId } from "@scout-for-lol/data";
import { RiotMatchIdSchema } from "@scout-for-lol/domain/identity/brands.ts";
import { loadPeopleInScope } from "#src/lib/viewer/people-in-scope.ts";
import { assertPlayerViewer } from "#src/consumer/viewer/player-viewer.ts";
import {
  serversState,
  viewerGuilds,
  withServers,
  type ViewerScope,
} from "#src/lib/viewer/scope.ts";
import {
  getLiveGame,
  listLiveGames,
} from "#src/live-roster/live-roster-view.ts";
import { webProcedure, router } from "#src/trpc/trpc.ts";

const ListInput = z
  .object({ guildId: DiscordGuildIdSchema.optional() })
  .default({});

const GameInput = z.object({ riotMatchId: RiotMatchIdSchema });

/** Live games the viewer may see, in one of their servers or everywhere. */
async function gamesFor(
  viewer: ViewerScope,
  guildId: DiscordGuildId | undefined,
) {
  if (guildId === undefined) {
    return await listLiveGames(await loadPeopleInScope(viewer), new Date());
  }
  if (viewer.servers.state === "unavailable") throw viewer.servers.error;
  const guild = viewerGuilds(viewer).find(({ id }) => id === guildId);
  if (guild === undefined) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Guild was not found" });
  }
  return await listLiveGames(
    await loadPeopleInScope(withServers(viewer, [guild])),
    new Date(),
  );
}

/**
 * The Live game page's endpoints.
 *
 * All read the `LiveGameRoster` table and nothing else: no Riot call, no S3
 * object, no lake query. Detection wrote the roster and a follow-up Activity
 * filled in the strangers' recent form; a page view only reads what is there,
 * so any number of viewers cost the same few indexed queries and none of the
 * Riot budget.
 *
 * Scope is the usual consumer scope, re-resolved on every request, and then a
 * game is only visible when someone the viewer may see is in it. A game
 * that does not exist and a game the viewer may not see answer alike.
 */
export const consumerLiveRouter = router({
  games: webProcedure.input(ListInput).query(async ({ ctx, input }) => {
    const viewer = await assertPlayerViewer(ctx.user);
    return {
      servers: serversState(viewer),
      games: await gamesFor(viewer, input.guildId),
    };
  }),

  /**
   * The bare list, for tabs opened before `games` existed. It cannot say that
   * the servers are missing, so an outage fails here as it always has. Remove
   * in Stage 7 of the Scout redesign.
   */
  list: webProcedure.input(ListInput).query(async ({ ctx, input }) => {
    const viewer = await assertPlayerViewer(ctx.user);
    if (viewer.servers.state === "unavailable") throw viewer.servers.error;
    return await gamesFor(viewer, input.guildId);
  }),

  game: webProcedure.input(GameInput).query(async ({ ctx, input }) => {
    const viewer = await assertPlayerViewer(ctx.user);
    const game = await getLiveGame({
      people: await loadPeopleInScope(viewer),
      riotMatchId: input.riotMatchId,
      now: new Date(),
    });
    if (game === null) {
      // A friend may be in it, and Scout cannot tell.
      if (viewer.servers.state === "unavailable") throw viewer.servers.error;
      throw new TRPCError({ code: "NOT_FOUND", message: "Game was not found" });
    }
    return game;
  }),
});
