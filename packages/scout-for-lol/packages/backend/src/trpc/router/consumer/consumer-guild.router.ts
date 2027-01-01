import type { DiscordGuildId } from "@scout-for-lol/domain/identity/discord.ts";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { DiscordGuildIdSchema } from "@scout-for-lol/data";
import type { AccountUser } from "#src/lib/account-user.ts";
import { assertPlayerViewer } from "#src/consumer/viewer/player-viewer.ts";
import { requireViewerGuilds, viewerGuilds } from "#src/lib/viewer/scope.ts";
import { getGuildServerPage } from "#src/trpc/router/consumer/server/server-page.ts";
import { discordProcedure, router, webProcedure } from "#src/trpc/trpc.ts";

const GuildInput = z.object({ guildId: DiscordGuildIdSchema });

async function authorizedGuild(user: AccountUser, guildId: DiscordGuildId) {
  const guilds = requireViewerGuilds(await assertPlayerViewer(user));
  const guild = guilds.find((candidate) => candidate.id === guildId);
  if (guild === undefined)
    throw new TRPCError({ code: "NOT_FOUND", message: "Guild was not found" });
  return guild;
}

export const consumerGuildRouter = router({
  list: webProcedure.query(async ({ ctx }) => {
    const viewer = await assertPlayerViewer(ctx.user);
    if (viewer.servers.state === "unavailable") throw viewer.servers.error;
    return viewerGuilds(viewer).map((guild) => ({
      id: guild.id,
      name: guild.name,
      icon: guild.icon,
    }));
  }),

  server: discordProcedure.input(GuildInput).query(async ({ ctx, input }) => {
    const guild = await authorizedGuild(ctx.user, input.guildId);
    return await getGuildServerPage({
      guild: { id: guild.id, name: guild.name },
      viewerDiscordId: ctx.user.discordId,
      nowMs: Date.now(),
    });
  }),
});
