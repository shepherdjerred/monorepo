import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  DiscordGuildIdSchema,
  HallSettingsSchema,
  type DiscordGuildId,
} from "@scout-for-lol/data";
import configuration from "#src/configuration.ts";
import { isPolicyEnabled } from "#src/configuration/flags.ts";
import { prisma } from "#src/database/index.ts";
import { launchHallBaseline } from "#src/progression/hall/launch.ts";
import { getHall } from "#src/progression/hall/read.ts";
import {
  getHallSettings,
  requestFullHallBaseline,
  updateHallSettings,
} from "#src/progression/hall/settings.ts";
import {
  guildMutationProcedure,
  guildProcedure,
  resolveGuildPermissions,
} from "#src/trpc/guild-permission.ts";
import { assertChannelInGuild } from "#src/trpc/guild-guard.ts";
import { router, discordProcedure } from "#src/trpc/trpc.ts";
import { isDevGuildOverrideGuild } from "#src/lib/discord-rest.ts";
import { guildFeatureStatus } from "#src/trpc/guild-feature-status.ts";

const GuildInputSchema = z.strictObject({ guildId: DiscordGuildIdSchema });

async function assertHallEnabled(guildId: DiscordGuildId): Promise<void> {
  if (
    !(await isPolicyEnabled("hall_of_fame_enabled", { server: guildId })) &&
    !isDevGuildOverrideGuild(guildId)
  ) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Hall of Fame is unavailable",
    });
  }
}

export const hallRouter = router({
  status: discordProcedure.query(
    async ({ ctx }) =>
      await guildFeatureStatus(
        ctx.user,
        async (guildId) =>
          await isPolicyEnabled("hall_of_fame_enabled", { server: guildId }),
      ),
  ),
  get: discordProcedure
    .input(GuildInputSchema)
    .query(async ({ ctx, input }) => {
      await assertHallEnabled(input.guildId);
      await resolveGuildPermissions(ctx.user, input.guildId);
      return await getHall(prisma, input.guildId);
    }),
  getSettings: guildProcedure("reports", "read")
    .input(GuildInputSchema)
    .query(async ({ input }) => {
      await assertHallEnabled(input.guildId);
      return await getHallSettings(prisma, input.guildId);
    }),
  updateSettings: guildMutationProcedure("reports", "update")
    .input(HallSettingsSchema)
    .mutation(async ({ ctx, input }) => {
      await assertHallEnabled(input.guildId);
      if (input.channelId !== null) {
        await assertChannelInGuild({
          guildId: input.guildId,
          channelId: input.channelId,
        });
      }
      const result = await updateHallSettings(prisma, {
        settings: input,
        actorDiscordId: ctx.user.discordId,
        stage: configuration.environment,
      });
      await launchHallBaseline(configuration.environment, result.baseline);
      return result;
    }),
  startBaseline: guildMutationProcedure("reports", "update")
    .input(GuildInputSchema)
    .mutation(async ({ ctx, input }) => {
      await assertHallEnabled(input.guildId);
      const request = await requestFullHallBaseline(prisma, {
        guildId: input.guildId,
        actorDiscordId: ctx.user.discordId,
        stage: configuration.environment,
      });
      if (request === null) {
        // BAD_REQUEST is an expected client error: surfaced as 4xx, never
        // shipped to Bugsink.
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Enable at least one Hall of Fame queue family and record to start a baseline.",
        });
      }
      await launchHallBaseline(configuration.environment, request);
      return request;
    }),
});
