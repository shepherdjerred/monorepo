import { z } from "zod";
import { TRPCError } from "@trpc/server";
import {
  DiscordChannelIdSchema,
  DiscordGuildIdSchema,
  QueueTypeSchema,
  SubscriptionFilterSpecSchema,
  type DiscordChannelId,
  type DiscordGuildId,
} from "@scout-for-lol/data";
import { assertChannelInGuild } from "#src/trpc/guild-guard.ts";
import { guildMutationProcedure } from "#src/trpc/guild-permission.ts";
import { bulkMoveSubscriptions } from "#src/lib/subscription/move.ts";
import {
  excludeQueuesFromChannel,
  setChannelFilters,
} from "#src/lib/subscription/filters.ts";
import { runAuditedMutation } from "#src/lib/audit/audited-mutation.ts";

async function assertOptionalChannelInGuild(
  guildId: DiscordGuildId,
  channelId: DiscordChannelId | undefined,
): Promise<{ channelId?: DiscordChannelId }> {
  if (channelId === undefined) return {};
  await assertChannelInGuild({ guildId, channelId });
  return { channelId };
}

export const subscriptionBulkProcedures = {
  bulkMoveChannel: guildMutationProcedure("subscriptions", "update")
    .input(
      z.object({
        guildId: DiscordGuildIdSchema,
        fromChannelId: DiscordChannelIdSchema.optional(),
        toChannelId: DiscordChannelIdSchema,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      // Only verify the destination channel is postable in this guild: the
      // source channel may be deleted or missing Send Messages (the exact case
      // that surfaces a GuildPermissionError banner).
      await assertChannelInGuild({
        guildId: input.guildId,
        channelId: input.toChannelId,
      });

      if (
        input.fromChannelId !== undefined &&
        input.fromChannelId === input.toChannelId
      ) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Source and destination channels are the same",
        });
      }

      return runAuditedMutation(
        ctx,
        input.guildId,
        (tx) =>
          bulkMoveSubscriptions(
            {
              guildId: input.guildId,
              ...(input.fromChannelId === undefined
                ? {}
                : { fromChannelId: input.fromChannelId }),
              toChannelId: input.toChannelId,
            },
            tx,
          ),
        (result) =>
          result.movedCount > 0 || result.deduplicatedCount > 0
            ? {
                action: "SUBSCRIPTION_MOVE",
                targetChannelId: input.toChannelId,
                payload: {
                  bulk: true,
                  fromChannelId: input.fromChannelId ?? null,
                  toChannelId: input.toChannelId,
                  movedCount: result.movedCount,
                  deduplicatedCount: result.deduplicatedCount,
                },
              }
            : null,
      );
    }),

  setChannelFilters: guildMutationProcedure("subscriptions", "update")
    .input(
      z.object({
        guildId: DiscordGuildIdSchema,
        channelId: DiscordChannelIdSchema.optional(),
        filters: SubscriptionFilterSpecSchema.nullable(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const channelScope = await assertOptionalChannelInGuild(
        input.guildId,
        input.channelId,
      );
      return runAuditedMutation(
        ctx,
        input.guildId,
        (tx) =>
          setChannelFilters(
            {
              guildId: input.guildId,
              ...channelScope,
              filters: input.filters,
              actorDiscordId: ctx.user.discordId,
            },
            tx,
          ),
        (result) =>
          result.kind === "updated"
            ? {
                action: "SUBSCRIPTION_BULK_SET_FILTERS",
                targetChannelId: input.channelId ?? null,
                payload: { filters: input.filters, count: result.count },
              }
            : null,
      );
    }),

  excludeQueues: guildMutationProcedure("subscriptions", "update")
    .input(
      z.object({
        guildId: DiscordGuildIdSchema,
        channelId: DiscordChannelIdSchema.optional(),
        excludedQueues: z.array(QueueTypeSchema).min(1),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const channelScope = await assertOptionalChannelInGuild(
        input.guildId,
        input.channelId,
      );
      return runAuditedMutation(
        ctx,
        input.guildId,
        (tx) =>
          excludeQueuesFromChannel(
            {
              guildId: input.guildId,
              ...channelScope,
              excludedQueues: input.excludedQueues,
              actorDiscordId: ctx.user.discordId,
            },
            tx,
          ),
        (result) =>
          result.kind === "updated" && result.updatedCount > 0
            ? {
                action: "SUBSCRIPTION_BULK_SET_FILTERS",
                targetChannelId: input.channelId ?? null,
                payload: {
                  excludedQueues: input.excludedQueues,
                  updatedCount: result.updatedCount,
                  unchangedCount: result.unchangedCount,
                  skippedCount: result.skippedCount,
                },
              }
            : null,
      );
    }),
};
