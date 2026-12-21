/**
 * Web-UI subscription management. The dashboard is the canonical surface for
 * list/add/remove/add-channel/move and advanced filters. The Discord layer only
 * exposes the intentionally small `/track` and `/list` onboarding helpers.
 *
 * Every state-changing procedure runs the domain mutation AND the audit
 * row insert inside a single Prisma transaction so they commit
 * atomically — either both land or neither does.
 */

import { z } from "zod";
import { TRPCError } from "@trpc/server";
import {
  DiscordChannelIdSchema,
  DiscordGuildIdSchema,
  RegionSchema,
  RiotIdSchema,
  DiscordAccountIdSchema,
  SubscriptionFilterSpecSchema,
} from "@scout-for-lol/data";
import { router } from "#src/trpc/trpc.ts";
import { assertChannelInGuild } from "#src/trpc/guild-guard.ts";
import {
  guildProcedure,
  guildMutationProcedure,
} from "#src/trpc/guild-permission.ts";
import { prisma } from "#src/database/index.ts";
import {
  addSubscription,
  resolveSubscriptionPuuid,
  runBackfillAfterCommit,
} from "#src/lib/subscription/add.ts";
import type { AddSubscriptionResult } from "#src/lib/subscription/types.ts";
import { removeSubscription } from "#src/lib/subscription/remove.ts";
import {
  bulkMoveSubscriptions,
  moveSubscription,
} from "#src/lib/subscription/move.ts";
import { addSubscriptionChannel } from "#src/lib/subscription/add-channel.ts";
import {
  setSubscriptionFilters,
  setChannelFilters,
} from "#src/lib/subscription/filters.ts";
import { setSubscriptionMuted } from "#src/lib/subscription/mute.ts";
import { listSubscriptions } from "#src/lib/subscription/list.ts";
import { ListSubscriptionsInputSchema } from "#src/lib/subscription/types.ts";
import { listActiveGuildPermissionErrors } from "#src/database/guild-permission-errors.ts";
import { listGuildAuditLog, recordAudit } from "#src/lib/audit/index.ts";
import { runAuditedMutation } from "#src/lib/audit/audited-mutation.ts";
import { captureFirstSubscriptionCreated } from "#src/analytics/guild-lifecycle.ts";
import { isPolicyEnabled } from "#src/configuration/flags.ts";

const GuildIdInput = z.object({ guildId: DiscordGuildIdSchema });

export const subscriptionRouter = router({
  list: guildProcedure("subscriptions", "read")
    .input(ListSubscriptionsInputSchema)
    .query(({ input }) => listSubscriptions(input)),

  permissionErrors: guildProcedure("subscriptions", "read")
    .input(GuildIdInput)
    .query(({ input }) =>
      listActiveGuildPermissionErrors(prisma, input.guildId),
    ),

  listAuditLog: guildProcedure("audit", "read")
    .input(
      GuildIdInput.extend({
        limit: z.number().int().min(1).max(500).default(50),
        cursor: z.number().int().min(1).optional(),
      }),
    )
    .query(({ input }) => listGuildAuditLog(input, prisma)),

  add: guildMutationProcedure("subscriptions", "create")
    .input(
      z.object({
        guildId: DiscordGuildIdSchema,
        channelId: DiscordChannelIdSchema,
        region: RegionSchema,
        riotId: RiotIdSchema,
        alias: z.string().min(1),
        discordUserId: DiscordAccountIdSchema.optional(),
        filters: SubscriptionFilterSpecSchema.nullable().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertChannelInGuild({
        guildId: input.guildId,
        channelId: input.channelId,
      });
      const actorDiscordId = ctx.user.discordId;

      // Riot lookup runs OUTSIDE the transaction — Prisma's 5s tx
      // timeout vs. Riot's 1-3s typical (with occasional spikes) would
      // trip P2028 Transaction already closed for slow upstreams.
      const puuidResult = await resolveSubscriptionPuuid(
        input.riotId,
        input.region,
      );
      if (puuidResult.kind !== "ok") {
        const notFound: AddSubscriptionResult = {
          kind: "riot-id-not-found",
          message: puuidResult.message,
        };
        return notFound;
      }
      const puuid = puuidResult.puuid;
      // Seed the stored Riot ID from Riot's canonical casing (surfaced by the
      // resolve above), not the user-typed input.
      const canonicalRiotId = {
        game_name: puuidResult.gameName,
        tag_line: puuidResult.tagLine,
      };
      const initialHistoryImportEnabled = await isPolicyEnabled(
        "initial_match_history_import_enabled",
        { server: input.guildId },
      );

      const result: AddSubscriptionResult = await runAuditedMutation(
        ctx,
        input.guildId,
        async (tx): Promise<AddSubscriptionResult> => {
          const created = await addSubscription(
            {
              guildId: input.guildId,
              channelId: input.channelId,
              region: input.region,
              riotId: canonicalRiotId,
              alias: input.alias,
              discordUserId: input.discordUserId,
              creatorDiscordId: actorDiscordId,
              filters: input.filters ?? null,
            },
            puuid,
            tx,
            initialHistoryImportEnabled,
          );
          // addSubscription preserves its public result contract by turning
          // database failures into `internal-error`. Rethrow inside this
          // transaction so Account and import-job creation stay atomic.
          if (created.kind === "internal-error") {
            throw new Error(
              `Subscription creation failed for ${input.alias}: ${created.message}`,
            );
          }
          return created;
        },
        (r) => {
          if (r.kind === "created") {
            return {
              action: "SUBSCRIPTION_ADD",
              targetChannelId: input.channelId,
              targetPlayerId: r.player.id,
              targetAccountId: r.account.id,
              payload: {
                riotId: input.riotId,
                region: input.region,
                alias: input.alias,
                isAddingToExistingPlayer: r.isAddingToExistingPlayer,
              },
            };
          }
          // A duplicate subscription still commits the new account row.
          if (r.kind === "subscription-already-exists") {
            return {
              action: "ACCOUNT_ADD",
              targetChannelId: input.channelId,
              targetPlayerId: r.playerId,
              targetAccountId: r.accountId,
              payload: {
                riotId: input.riotId,
                region: input.region,
                alias: input.alias,
              },
            };
          }
          return null;
        },
      );

      if (result.kind === "created" && result.isFirstSubscription) {
        await captureFirstSubscriptionCreated(input.guildId, "web");
      }
      if (
        !initialHistoryImportEnabled &&
        (result.kind === "created" ||
          result.kind === "subscription-already-exists")
      ) {
        void runBackfillAfterCommit({
          alias: input.alias,
          puuid,
          region: input.region,
          discordUserId: input.discordUserId,
        });
      }

      return result;
    }),

  remove: guildMutationProcedure("subscriptions", "delete")
    .input(
      z.object({
        guildId: DiscordGuildIdSchema,
        channelId: DiscordChannelIdSchema,
        alias: z.string().min(1),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const actorDiscordId = ctx.user.discordId;

      return runAuditedMutation(
        ctx,
        input.guildId,
        (tx) =>
          removeSubscription(
            {
              guildId: input.guildId,
              channelId: input.channelId,
              alias: input.alias,
              actorDiscordId,
            },
            tx,
          ),
        (result) =>
          result.kind === "removed"
            ? {
                action: "SUBSCRIPTION_REMOVE",
                targetChannelId: input.channelId,
                payload: {
                  alias: input.alias,
                  remainingChannelIds: result.remainingChannelIds,
                },
              }
            : null,
      );
    }),

  addChannel: guildMutationProcedure("subscriptions", "create")
    .input(
      z.object({
        guildId: DiscordGuildIdSchema,
        alias: z.string().min(1),
        channelId: DiscordChannelIdSchema,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertChannelInGuild({
        guildId: input.guildId,
        channelId: input.channelId,
      });
      const actorDiscordId = ctx.user.discordId;

      return runAuditedMutation(
        ctx,
        input.guildId,
        (tx) =>
          addSubscriptionChannel(
            {
              guildId: input.guildId,
              alias: input.alias,
              channelId: input.channelId,
              actorDiscordId,
            },
            tx,
          ),
        (result) =>
          result.kind === "added"
            ? {
                action: "SUBSCRIPTION_ADD_CHANNEL",
                targetChannelId: input.channelId,
                payload: { alias: input.alias },
              }
            : null,
      );
    }),

  move: guildMutationProcedure("subscriptions", "update")
    .input(
      z.object({
        guildId: DiscordGuildIdSchema,
        alias: z.string().min(1),
        fromChannelId: DiscordChannelIdSchema,
        toChannelId: DiscordChannelIdSchema,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertChannelInGuild({
        guildId: input.guildId,
        channelId: input.fromChannelId,
      });
      await assertChannelInGuild({
        guildId: input.guildId,
        channelId: input.toChannelId,
      });
      const actorDiscordId = ctx.user.discordId;

      if (input.fromChannelId === input.toChannelId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Source and destination channels are the same",
        });
      }

      return runAuditedMutation(
        ctx,
        input.guildId,
        (tx) =>
          moveSubscription(
            {
              guildId: input.guildId,
              alias: input.alias,
              fromChannelId: input.fromChannelId,
              toChannelId: input.toChannelId,
              actorDiscordId,
            },
            tx,
          ),
        (result) =>
          result.kind === "moved"
            ? {
                action: "SUBSCRIPTION_MOVE",
                payload: {
                  alias: input.alias,
                  fromChannelId: input.fromChannelId,
                  toChannelId: input.toChannelId,
                },
              }
            : null,
      );
    }),

  setFilters: guildMutationProcedure("subscriptions", "update")
    .input(
      z.object({
        guildId: DiscordGuildIdSchema,
        channelId: DiscordChannelIdSchema,
        alias: z.string().min(1),
        filters: SubscriptionFilterSpecSchema.nullable(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertChannelInGuild({
        guildId: input.guildId,
        channelId: input.channelId,
      });
      const actorDiscordId = ctx.user.discordId;

      return runAuditedMutation(
        ctx,
        input.guildId,
        (tx) =>
          setSubscriptionFilters(
            {
              guildId: input.guildId,
              channelId: input.channelId,
              alias: input.alias,
              filters: input.filters,
              actorDiscordId,
            },
            tx,
          ),
        (result) =>
          result.kind === "updated"
            ? {
                action: "SUBSCRIPTION_SET_FILTERS",
                targetChannelId: input.channelId,
                payload: { alias: input.alias, filters: input.filters },
              }
            : null,
      );
    }),

  setMuted: guildMutationProcedure("subscriptions", "update")
    .input(
      z.object({
        guildId: DiscordGuildIdSchema,
        channelId: DiscordChannelIdSchema,
        alias: z.string().min(1),
        isMuted: z.boolean(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertChannelInGuild({
        guildId: input.guildId,
        channelId: input.channelId,
      });
      const actorDiscordId = ctx.user.discordId;

      return prisma.$transaction(async (tx) => {
        const result = await setSubscriptionMuted(
          {
            guildId: input.guildId,
            channelId: input.channelId,
            alias: input.alias,
            isMuted: input.isMuted,
            actorDiscordId,
          },
          tx,
        );

        if (result.kind === "updated") {
          await recordAudit(
            {
              action: "SUBSCRIPTION_SET_MUTED",
              actorDiscordId,
              serverId: input.guildId,
              targetChannelId: input.channelId,
              payload: { alias: input.alias, isMuted: input.isMuted },
              ipAddress: ctx.webSession.ipAddress,
              userAgent: ctx.webSession.userAgent,
            },
            tx,
          );
        }

        return result;
      });
    }),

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
      if (input.channelId !== undefined) {
        await assertChannelInGuild({
          guildId: input.guildId,
          channelId: input.channelId,
        });
      }
      const actorDiscordId = ctx.user.discordId;

      return runAuditedMutation(
        ctx,
        input.guildId,
        (tx) =>
          setChannelFilters(
            {
              guildId: input.guildId,
              ...(input.channelId === undefined
                ? {}
                : { channelId: input.channelId }),
              filters: input.filters,
              actorDiscordId,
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
});
