import { assertDaresScope } from "#src/consumer/dares-access.ts";
import {
  getDareNotificationPreferences,
  updateDareNotificationPreferences,
} from "#src/dares/notification-preferences.ts";
import { discordMutationProcedure, discordProcedure } from "#src/trpc/trpc.ts";
import { DiscordGuildIdSchema } from "@scout-for-lol/data";
import { z } from "zod";
const GuildInput = z.object({ guildId: DiscordGuildIdSchema });
export const dareNotificationProcedures = {
  notificationPreferences: discordProcedure
    .input(GuildInput)
    .query(async ({ ctx, input }) => {
      await assertDaresScope(ctx.user, input.guildId);
      return await getDareNotificationPreferences({
        serverId: input.guildId,
        discordId: ctx.user.discordId,
      });
    }),
  setNotificationPreferences: discordMutationProcedure
    .input(
      GuildInput.extend({
        dareLifecycleDms: z.boolean().optional(),
        dareProgressDms: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertDaresScope(ctx.user, input.guildId);
      const { guildId, dareLifecycleDms, dareProgressDms } = input;
      const updates = {
        ...(dareLifecycleDms === undefined ? {} : { dareLifecycleDms }),
        ...(dareProgressDms === undefined ? {} : { dareProgressDms }),
      };
      return await updateDareNotificationPreferences({
        serverId: guildId,
        discordId: ctx.user.discordId,
        updates,
      });
    }),
};
