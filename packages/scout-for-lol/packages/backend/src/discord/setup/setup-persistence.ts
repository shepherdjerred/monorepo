/**
 * Persistence and audit helpers for Discord-native interactive setup.
 */

import type {
  DiscordAccountId,
  DiscordChannelId,
  DiscordGuildId,
  LeaguePuuid,
  Region,
  SubscriptionFilterSpec,
} from "@scout-for-lol/data";
import { isPolicyEnabled } from "#src/configuration/flags.ts";
import { prisma } from "#src/database/index.ts";
import { captureFirstSubscriptionCreated } from "#src/analytics/guild-lifecycle.ts";
import { recordAudit } from "#src/lib/audit/index.ts";
import {
  addSubscription,
  runBackfillAfterCommit,
} from "#src/lib/subscription/add.ts";
import { setSubscriptionFilters } from "#src/lib/subscription/filters.ts";
import type { AddSubscriptionResult } from "#src/lib/subscription/types.ts";

export async function trackSetupPlayer(params: {
  guildId: DiscordGuildId;
  channelId: DiscordChannelId;
  region: Region;
  gameName: string;
  tagLine: string;
  puuid: LeaguePuuid;
  alias: string;
  creatorDiscordId: DiscordAccountId;
  filters: SubscriptionFilterSpec | null;
  source: string;
}): Promise<AddSubscriptionResult> {
  const initialHistoryImportEnabled = await isPolicyEnabled(
    "initial_match_history_import_enabled",
    { server: params.guildId },
  );
  const canonicalRiotId = {
    game_name: params.gameName,
    tag_line: params.tagLine,
  };

  const result = await prisma.$transaction(async (tx) => {
    const created = await addSubscription(
      {
        guildId: params.guildId,
        channelId: params.channelId,
        region: params.region,
        riotId: canonicalRiotId,
        alias: params.alias,
        creatorDiscordId: params.creatorDiscordId,
        filters: params.filters,
      },
      params.puuid,
      tx,
      initialHistoryImportEnabled,
    );
    if (created.kind === "created") {
      await recordAudit(
        {
          action: "SUBSCRIPTION_ADD",
          actorDiscordId: params.creatorDiscordId,
          serverId: params.guildId,
          targetChannelId: params.channelId,
          targetPlayerId: created.player.id,
          targetAccountId: created.account.id,
          payload: {
            riotId: canonicalRiotId,
            region: params.region,
            alias: params.alias,
            isAddingToExistingPlayer: created.isAddingToExistingPlayer,
            source: params.source,
          },
        },
        tx,
      );
    }
    if (created.kind === "subscription-already-exists") {
      await recordAudit(
        {
          action: "ACCOUNT_ADD",
          actorDiscordId: params.creatorDiscordId,
          serverId: params.guildId,
          targetChannelId: params.channelId,
          targetPlayerId: created.playerId,
          targetAccountId: created.accountId,
          payload: {
            riotId: canonicalRiotId,
            region: params.region,
            alias: params.alias,
            source: params.source,
          },
        },
        tx,
      );
    }
    if (created.kind === "internal-error") {
      throw new Error(
        `Setup tracking failed for ${params.alias}: ${created.message}`,
      );
    }
    return created;
  });

  if (result.kind === "created" && result.isFirstSubscription) {
    await captureFirstSubscriptionCreated(params.guildId, "discord");
  }
  if (
    !initialHistoryImportEnabled &&
    (result.kind === "created" || result.kind === "subscription-already-exists")
  ) {
    void runBackfillAfterCommit({
      alias: params.alias,
      puuid: params.puuid,
      region: params.region,
      discordUserId: undefined,
    });
  }
  return result;
}

export async function updateSetupFilters(params: {
  guildId: DiscordGuildId;
  channelId: DiscordChannelId;
  aliases: readonly string[];
  filters: SubscriptionFilterSpec | null;
  actorDiscordId: DiscordAccountId;
}): Promise<void> {
  if (params.aliases.length === 0) return;
  await prisma.$transaction(async (tx) => {
    for (const alias of params.aliases) {
      const updated = await setSubscriptionFilters(
        {
          guildId: params.guildId,
          channelId: params.channelId,
          alias,
          filters: params.filters,
          actorDiscordId: params.actorDiscordId,
        },
        tx,
      );
      if (updated.kind === "updated") {
        await recordAudit(
          {
            action: "SUBSCRIPTION_SET_FILTERS",
            actorDiscordId: params.actorDiscordId,
            serverId: params.guildId,
            targetChannelId: params.channelId,
            payload: {
              alias,
              filters: params.filters,
              source: "discord:setup-auto",
            },
          },
          tx,
        );
      }
    }
  });
}
