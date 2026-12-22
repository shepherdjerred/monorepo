/**
 * Persistence and audit helpers for Discord-native interactive setup.
 */

import {
  regionShortLabel,
  type DiscordAccountId,
  type DiscordChannelId,
  type DiscordGuildId,
  type LeaguePuuid,
  type Region,
  type SubscriptionFilterSpec,
} from "@scout-for-lol/data";
import { isPolicyEnabled } from "#src/configuration/flags.ts";
import { prisma } from "#src/database/index.ts";
import { captureFirstSubscriptionCreated } from "#src/analytics/guild-lifecycle.ts";
import { recordAudit } from "#src/lib/audit/index.ts";
import {
  addSubscription,
  lockPlayerIdentity,
  runBackfillAfterCommit,
} from "#src/lib/subscription/add.ts";
import { setSubscriptionFilters } from "#src/lib/subscription/filters.ts";
import type { AddSubscriptionResult } from "#src/lib/subscription/types.ts";

/**
 * Resolve a collision-free player alias for Automatic Setup before calling
 * `addSubscription`. If an existing guild player owns `alias` for a different
 * PUUID, falls back to `gameName#tagLine`, then `gameName#tagLine (REGION)`,
 * and finally numbered variants so Automatic Setup never silently merges two
 * distinct people onto one Player record.
 */
export async function resolveAutoSetupAlias(params: {
  puuid: LeaguePuuid;
  alias: string;
  gameName: string;
  tagLine: string;
  region: Region;
  findPlayerByAlias: (
    alias: string,
  ) => Promise<{ accounts: readonly { puuid: LeaguePuuid }[] } | null>;
  lockAlias?: (alias: string) => Promise<void>;
}): Promise<string> {
  const {
    puuid,
    alias,
    gameName,
    tagLine,
    region,
    findPlayerByAlias,
    lockAlias,
  } = params;
  const riotId = `${gameName}#${tagLine}`;
  const shortRegion = regionShortLabel(region);
  const candidates = [alias];
  if (riotId !== alias) candidates.push(riotId);
  const withRegion = `${riotId} (${shortRegion})`;
  if (!candidates.includes(withRegion)) candidates.push(withRegion);

  const checkCandidate = async (candidate: string): Promise<boolean> => {
    if (lockAlias !== undefined) {
      await lockAlias(candidate);
    }
    const existing = await findPlayerByAlias(candidate);
    return (
      existing === null ||
      existing.accounts.some((account) => account.puuid === puuid)
    );
  };

  for (const candidate of candidates) {
    if (await checkCandidate(candidate)) return candidate;
  }

  let suffix = 2;
  for (;;) {
    const candidate = `${riotId} (${shortRegion} ${suffix.toString()})`;
    if (await checkCandidate(candidate)) return candidate;
    suffix += 1;
  }
}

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

  let effectiveAlias = params.alias;

  const result = await prisma.$transaction(async (tx) => {
    effectiveAlias =
      params.source === "discord:setup-auto"
        ? await resolveAutoSetupAlias({
            puuid: params.puuid,
            alias: params.alias,
            gameName: params.gameName,
            tagLine: params.tagLine,
            region: params.region,
            lockAlias: (candidate) =>
              lockPlayerIdentity(tx, params.guildId, candidate, null),
            findPlayerByAlias: (candidate) =>
              tx.player.findUnique({
                where: {
                  serverId_alias: {
                    serverId: params.guildId,
                    alias: candidate,
                  },
                },
                select: { accounts: { select: { puuid: true } } },
              }),
          })
        : params.alias;

    const created = await addSubscription(
      {
        guildId: params.guildId,
        channelId: params.channelId,
        region: params.region,
        riotId: canonicalRiotId,
        alias: effectiveAlias,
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
            alias: effectiveAlias,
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
            alias: effectiveAlias,
            source: params.source,
          },
        },
        tx,
      );
    }
    if (created.kind === "internal-error") {
      throw new Error(
        `Setup tracking failed for ${effectiveAlias}: ${created.message}`,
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
      alias: effectiveAlias,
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
