/**
 * Modal submission handlers and shared dependency types for Discord setup.
 */

import {
  MessageFlags,
  type ActionRowBuilder,
  type ButtonBuilder,
  type Interaction,
  type StringSelectMenuBuilder,
} from "discord.js";
import {
  DiscordAccountIdSchema,
  DiscordChannelIdSchema,
  DiscordGuildIdSchema,
  RiotIdSchema,
  type DiscordAccountId,
  type DiscordChannelId,
  type DiscordGuildId,
  type LeaguePuuid,
  type Region,
} from "@scout-for-lol/data";
import type { resolveSubscriptionPuuid } from "#src/lib/subscription/add.ts";
import type { AddSubscriptionResult } from "#src/lib/subscription/types.ts";
import type {
  ExpandSocialGraphInput,
  ExpandSocialGraphResult,
} from "#src/lib/teammates/social-graph.ts";
import { formatTrackResult } from "#src/discord/commands/track.ts";
import type {
  trackSetupPlayer,
  updateSetupFilters,
} from "#src/discord/setup/setup-persistence.ts";
import {
  MAX_DISCORD_SELECT_OPTIONS,
  SETUP_SESSION_TTL_MS,
  buildExcludeAramFilters,
  hasSetupPermission,
  parseFriendlyRegion,
  parseSetupCustomId,
  subscriptionsDashboardUrl,
  type PermissionContainer,
  type SetupSeedAccount,
  type SetupSession,
  type SetupSessionStore,
} from "#src/discord/setup/setup-session.ts";
import { buildSuggestionResponsePayload } from "#src/discord/setup/setup-ui.ts";

export const PERMISSION_DENIED_MESSAGE =
  "You need **Administrator**, **Manage Server**, or **Manage Channels** permission to configure Scout.";

export const SESSION_EXPIRED_MESSAGE =
  "This setup menu has expired. Click **⚡ Automatic Setup** or run `/setup` to start again.";

export type SetupDeps = {
  readonly sessions: SetupSessionStore;
  readonly resolvePuuid: typeof resolveSubscriptionPuuid;
  readonly trackPlayer: typeof trackSetupPlayer;
  readonly updateFilters: typeof updateSetupFilters;
  readonly expandGraph: (
    input: ExpandSocialGraphInput,
  ) => Promise<ExpandSocialGraphResult>;
};

export type SetupComponents = (
  | ActionRowBuilder<StringSelectMenuBuilder>
  | ActionRowBuilder<ButtonBuilder>
)[];

export type SetupModalInteraction = {
  customId: string;
  guildId: Interaction["guildId"];
  channelId: Interaction["channelId"];
  user: { id: string };
  memberPermissions: PermissionContainer | null;
  fields: {
    getTextInputValue: (customId: string) => string;
  };
  reply: (options: {
    content: string;
    flags?: MessageFlags.Ephemeral;
  }) => Promise<unknown>;
  deferReply: (options: { flags?: MessageFlags.Ephemeral }) => Promise<unknown>;
  editReply: (options: {
    content: string;
    components?: SetupComponents;
  }) => Promise<unknown>;
};

export type SetupSelectInteraction = {
  customId: string;
  guildId: Interaction["guildId"];
  channelId: Interaction["channelId"];
  user: { id: string };
  memberPermissions: PermissionContainer | null;
  values: string[];
  reply: (options: {
    content: string;
    flags?: MessageFlags.Ephemeral;
  }) => Promise<unknown>;
  deferUpdate: () => Promise<unknown>;
  editReply: (options: {
    content: string;
    components?: SetupComponents;
  }) => Promise<unknown>;
};

type TrackedSeedOutcome = {
  readonly alias: string;
  readonly trackedInSetupChannel: boolean;
  readonly otherChannelIds: readonly string[];
};

function resolveTrackedSeedOutcome(
  result: AddSubscriptionResult,
  channelId: DiscordChannelId,
): TrackedSeedOutcome | null {
  switch (result.kind) {
    case "created":
      return {
        alias: result.player.alias,
        trackedInSetupChannel: true,
        otherChannelIds: [],
      };
    case "subscription-already-exists":
      return {
        alias: result.playerAlias,
        trackedInSetupChannel: true,
        otherChannelIds: [],
      };
    case "account-already-subscribed":
      return {
        alias: result.existingPlayerAlias,
        trackedInSetupChannel: result.channelIds.includes(channelId),
        otherChannelIds: result.channelIds,
      };
    case "subscription-limit-reached":
    case "account-limit-reached":
    case "riot-id-not-found":
    case "internal-error":
      return null;
  }
}

function formatAutoTrackPrefix(params: {
  trackKind: AddSubscriptionResult["kind"];
  outcome: TrackedSeedOutcome;
  channelId: DiscordChannelId;
  riotIdLabel: string;
}): string {
  const { trackKind, outcome, channelId, riotIdLabel } = params;
  if (trackKind === "created") {
    return `✅ Now tracking **${outcome.alias}** (${riotIdLabel})!`;
  }
  if (outcome.trackedInSetupChannel) {
    return `ℹ️ **${outcome.alias}** is already tracked in <#${channelId}> — checking for teammates!`;
  }
  if (outcome.otherChannelIds.length > 0) {
    const channelList = outcome.otherChannelIds
      .map((id) => `<#${id}>`)
      .join(", ");
    return `ℹ️ **${outcome.alias}** is already tracked in ${channelList} (not <#${channelId}>) — checking for teammates to track in <#${channelId}>!`;
  }
  return `ℹ️ **${outcome.alias}** is already registered on this server (not tracked in <#${channelId}>) — checking for teammates to track in <#${channelId}>!`;
}

function autoSetupStatusLine(params: {
  trackKind: AddSubscriptionResult["kind"];
  outcome: TrackedSeedOutcome;
  channelId: DiscordChannelId;
  riotIdLabel: string;
  graphResult: ExpandSocialGraphResult;
}): string {
  const trackPrefix = formatAutoTrackPrefix(params);
  switch (params.graphResult.kind) {
    case "riot-unavailable":
      return `${trackPrefix} ⚠️ Match history is temporarily unavailable right now.`;
    case "no-matches":
      return `${trackPrefix} No recent match history was found yet.`;
    case "ok":
      return `${trackPrefix} Found **${params.graphResult.suggestions.length.toString()}** suggested teammate${params.graphResult.suggestions.length === 1 ? "" : "s"} from recent games.`;
  }
}

async function completeAutoModalSubmit(params: {
  interaction: SetupModalInteraction;
  guildId: DiscordGuildId;
  channelId: DiscordChannelId;
  userId: DiscordAccountId;
  region: Region;
  puuid: LeaguePuuid;
  gameName: string;
  tagLine: string;
  deps: SetupDeps;
}): Promise<void> {
  const {
    interaction,
    guildId,
    channelId,
    userId,
    region,
    puuid,
    gameName,
    tagLine,
    deps,
  } = params;
  const existingSession = deps.sessions.get(guildId, userId);
  const excludeAram = existingSession?.excludeAram ?? false;

  const trackResult = await deps.trackPlayer({
    guildId,
    channelId,
    region,
    gameName,
    tagLine,
    puuid,
    alias: gameName,
    creatorDiscordId: userId,
    filters: excludeAram ? buildExcludeAramFilters() : null,
    source: "discord:setup-auto",
  });

  const outcome = resolveTrackedSeedOutcome(trackResult, channelId);
  if (outcome === null) {
    await interaction.editReply({ content: formatTrackResult(trackResult) });
    return;
  }

  const seedAccount: SetupSeedAccount = {
    puuid,
    region,
    alias: outcome.alias,
  };
  const graphResult = await deps.expandGraph({
    guildId,
    seedAccounts: [seedAccount],
    seenMatchIds: [],
    matchCountPerSeed: 50,
    maxNewRiotFetches: 60,
    topN: MAX_DISCORD_SELECT_OPTIONS,
  });

  const session: SetupSession = {
    guildId,
    userId,
    channelId,
    seedAccounts: [seedAccount],
    unscannedSeeds: [],
    seenMatchIds:
      graphResult.kind === "ok" ? [...graphResult.scannedMatchIds] : [],
    excludeAram,
    addedAliases: outcome.trackedInSetupChannel ? [outcome.alias] : [],
    lastSuggestions:
      graphResult.kind === "ok" ? [...graphResult.suggestions] : [],
    expiresAt: Date.now() + SETUP_SESSION_TTL_MS,
  };
  deps.sessions.set(session);

  const statusLine = autoSetupStatusLine({
    trackKind: trackResult.kind,
    outcome,
    channelId,
    riotIdLabel: `${gameName}#${tagLine}`,
    graphResult,
  });
  await interaction.editReply(
    buildSuggestionResponsePayload(session, statusLine),
  );
}

export async function handleSetupModalSubmitWithDeps(
  interaction: SetupModalInteraction,
  deps: SetupDeps,
): Promise<void> {
  const action = parseSetupCustomId(interaction.customId);
  if (action !== "modal-auto" && action !== "modal-manual") return;

  if (
    interaction.guildId === null ||
    interaction.channelId === null ||
    !hasSetupPermission(interaction.memberPermissions)
  ) {
    await interaction.reply({
      content: PERMISSION_DENIED_MESSAGE,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const guildId = DiscordGuildIdSchema.safeParse(interaction.guildId);
  const channelId = DiscordChannelIdSchema.safeParse(interaction.channelId);
  const userId = DiscordAccountIdSchema.safeParse(interaction.user.id);
  if (!guildId.success || !channelId.success || !userId.success) {
    await interaction.reply({
      content: "Setup can only be run inside a Discord server channel.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const rawRiotId = interaction.fields.getTextInputValue("riotId").trim();
  const rawRegion = interaction.fields.getTextInputValue("region").trim();

  const riotIdParsed = RiotIdSchema.safeParse(rawRiotId);
  if (!riotIdParsed.success) {
    await interaction.editReply({
      content:
        "❌ Invalid Riot ID. Enter it as `Name#TAG` (for example `Faker#KR1`).",
    });
    return;
  }

  const region = parseFriendlyRegion(rawRegion);
  if (region === null) {
    await interaction.editReply({
      content: `❌ Unknown region \`${rawRegion}\`. Try one of: \`NA\`, \`EUW\`, \`EUNE\`, \`KR\`, \`BR\`, \`LAN\`, \`LAS\`, \`OCE\`, \`JP\`, \`SG\`, \`RU\`, \`TR\`, \`VN\`, \`TW\`.`,
    });
    return;
  }

  const puuidResult = await deps.resolvePuuid(riotIdParsed.data, region);
  if (puuidResult.kind !== "ok") {
    await interaction.editReply({
      content: `❌ Scout could not find that Riot ID: ${puuidResult.message}`,
    });
    return;
  }

  if (action === "modal-manual") {
    const rawAlias = interaction.fields.getTextInputValue("alias").trim();
    const effectiveAlias =
      rawAlias.length > 0 ? rawAlias : puuidResult.gameName;
    const trackResult = await deps.trackPlayer({
      guildId: guildId.data,
      channelId: channelId.data,
      region,
      gameName: puuidResult.gameName,
      tagLine: puuidResult.tagLine,
      puuid: puuidResult.puuid,
      alias: effectiveAlias,
      creatorDiscordId: userId.data,
      filters: null,
      source: "discord:setup-manual",
    });
    const tip = `\n\nTip: Use \`/track\` anytime to add more players quickly, or manage everything at ${subscriptionsDashboardUrl(guildId.data)}`;
    await interaction.editReply({
      content: `${formatTrackResult(trackResult)}${tip}`,
    });
    return;
  }

  await completeAutoModalSubmit({
    interaction,
    guildId: guildId.data,
    channelId: channelId.data,
    userId: userId.data,
    region,
    puuid: puuidResult.puuid,
    gameName: puuidResult.gameName,
    tagLine: puuidResult.tagLine,
    deps,
  });
}
