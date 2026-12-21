/**
 * Modal submission and teammate select-menu handlers for Discord setup.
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
  type SubscriptionFilterSpec,
} from "@scout-for-lol/data";
import type { resolveSubscriptionPuuid } from "#src/lib/subscription/add.ts";
import type { AddSubscriptionResult } from "#src/lib/subscription/types.ts";
import type {
  ExpandSocialGraphInput,
  ExpandSocialGraphResult,
  SocialGraphSuggestion,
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
  buildSuggestionResponsePayload,
  hasSetupPermission,
  parseFriendlyRegion,
  parseSetupCustomId,
  subscriptionsDashboardUrl,
  type PermissionContainer,
  type SetupSeedAccount,
  type SetupSession,
  type SetupSessionStore,
} from "#src/discord/setup/setup-ui.ts";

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

function resolveTrackedAlias(result: AddSubscriptionResult): string | null {
  switch (result.kind) {
    case "created":
      return result.player.alias;
    case "account-already-subscribed":
      return result.existingPlayerAlias;
    case "subscription-already-exists":
      return result.playerAlias;
    case "subscription-limit-reached":
    case "account-limit-reached":
    case "riot-id-not-found":
    case "internal-error":
      return null;
  }
}

function autoSetupStatusLine(
  trackKind: AddSubscriptionResult["kind"],
  resolvedAlias: string,
  riotIdLabel: string,
  graphResult: ExpandSocialGraphResult,
): string {
  const trackPrefix =
    trackKind === "created"
      ? `✅ Now tracking **${resolvedAlias}** (${riotIdLabel})!`
      : `ℹ️ **${resolvedAlias}** is already tracked — checking for teammates!`;
  switch (graphResult.kind) {
    case "riot-unavailable":
      return `${trackPrefix} ⚠️ Match history is temporarily unavailable right now.`;
    case "no-matches":
      return `${trackPrefix} No recent match history was found yet.`;
    case "ok":
      return `${trackPrefix} Found **${graphResult.suggestions.length.toString()}** suggested teammate${graphResult.suggestions.length === 1 ? "" : "s"} from recent games.`;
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

  const resolvedAlias = resolveTrackedAlias(trackResult);
  if (resolvedAlias === null) {
    await interaction.editReply({ content: formatTrackResult(trackResult) });
    return;
  }

  const seedAccount: SetupSeedAccount = { puuid, region, alias: resolvedAlias };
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
    addedAliases: [resolvedAlias],
    lastSuggestions:
      graphResult.kind === "ok" ? [...graphResult.suggestions] : [],
    expiresAt: Date.now() + SETUP_SESSION_TTL_MS,
  };
  deps.sessions.set(session);

  const statusLine = autoSetupStatusLine(
    trackResult.kind,
    resolvedAlias,
    `${gameName}#${tagLine}`,
    graphResult,
  );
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

function recordSeedOnSession(
  session: SetupSession,
  seed: SetupSeedAccount,
): void {
  if (!session.addedAliases.includes(seed.alias)) {
    session.addedAliases.push(seed.alias);
  }
  if (!session.seedAccounts.some((item) => item.puuid === seed.puuid)) {
    session.seedAccounts.push(seed);
  }
  if (!session.unscannedSeeds.some((item) => item.puuid === seed.puuid)) {
    session.unscannedSeeds.push(seed);
  }
}

async function applySelectedSuggestion(params: {
  session: SetupSession;
  suggestion: SocialGraphSuggestion;
  filters: SubscriptionFilterSpec | null;
  deps: SetupDeps;
}): Promise<{
  addedAlias?: string;
  skippedNote?: string;
  removePuuid?: LeaguePuuid;
}> {
  const { session, suggestion, filters, deps } = params;
  const result = await deps.trackPlayer({
    guildId: session.guildId,
    channelId: session.channelId,
    region: suggestion.region,
    gameName: suggestion.gameName,
    tagLine: suggestion.tagLine,
    puuid: suggestion.puuid,
    alias: suggestion.suggestedAlias,
    creatorDiscordId: session.userId,
    filters,
    source: "discord:setup-auto",
  });

  switch (result.kind) {
    case "created":
    case "subscription-already-exists": {
      const alias =
        result.kind === "created" ? result.player.alias : result.playerAlias;
      recordSeedOnSession(session, {
        puuid: suggestion.puuid,
        region: suggestion.region,
        alias,
      });
      return { addedAlias: alias, removePuuid: suggestion.puuid };
    }
    case "account-already-subscribed":
      return {
        skippedNote: `${suggestion.riotId} (already tracked as ${result.existingPlayerAlias})`,
        removePuuid: suggestion.puuid,
      };
    case "subscription-limit-reached":
      return {
        skippedNote: `${suggestion.riotId} (server tracking limit reached)`,
      };
    case "account-limit-reached":
      return { skippedNote: `${suggestion.riotId} (account limit reached)` };
    case "riot-id-not-found":
      return { skippedNote: `${suggestion.riotId} (Riot ID not found)` };
    case "internal-error":
      return { skippedNote: `${suggestion.riotId} (could not be added)` };
  }
}

function formatSelectStatusLine(
  newlyAdded: readonly string[],
  skippedNotes: readonly string[],
): string {
  const parts: string[] = [];
  if (newlyAdded.length > 0)
    parts.push(`✅ Added **${newlyAdded.join(", ")}**!`);
  if (skippedNotes.length > 0) {
    parts.push(`ℹ️ Skipped: ${skippedNotes.join(", ")}.`);
  }
  return parts.length > 0 ? parts.join(" ") : "ℹ️ No new players were added.";
}

export async function handleSetupSelectMenuWithDeps(
  interaction: SetupSelectInteraction,
  deps: SetupDeps,
): Promise<void> {
  if (parseSetupCustomId(interaction.customId) !== "select") return;

  if (
    interaction.guildId === null ||
    !hasSetupPermission(interaction.memberPermissions)
  ) {
    await interaction.reply({
      content: PERMISSION_DENIED_MESSAGE,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const session = deps.sessions.get(interaction.guildId, interaction.user.id);
  if (session === undefined) {
    await interaction.reply({
      content: SESSION_EXPIRED_MESSAGE,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferUpdate();

  const suggestionByPuuid = new Map<string, SocialGraphSuggestion>(
    session.lastSuggestions.map((suggestion) => [suggestion.puuid, suggestion]),
  );
  const filters = session.excludeAram ? buildExcludeAramFilters() : null;
  const newlyAdded: string[] = [];
  const skippedNotes: string[] = [];
  const addedPuuids = new Set<LeaguePuuid>();

  for (const selectedPuuid of interaction.values) {
    const suggestion = suggestionByPuuid.get(selectedPuuid);
    if (suggestion === undefined) continue;
    const outcome = await applySelectedSuggestion({
      session,
      suggestion,
      filters,
      deps,
    });
    if (outcome.addedAlias !== undefined) newlyAdded.push(outcome.addedAlias);
    if (outcome.skippedNote !== undefined) {
      skippedNotes.push(outcome.skippedNote);
    }
    if (outcome.removePuuid !== undefined) addedPuuids.add(outcome.removePuuid);
  }

  session.lastSuggestions = session.lastSuggestions.filter(
    (suggestion) => !addedPuuids.has(suggestion.puuid),
  );
  deps.sessions.set(session);

  await interaction.editReply(
    buildSuggestionResponsePayload(
      session,
      formatSelectStatusLine(newlyAdded, skippedNotes),
    ),
  );
}
