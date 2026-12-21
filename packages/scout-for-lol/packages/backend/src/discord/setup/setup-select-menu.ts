/**
 * Teammate select-menu submission handler for Discord Automatic Setup.
 */

import { MessageFlags } from "discord.js";
import {
  disambiguateAlias,
  type LeaguePuuid,
  type SubscriptionFilterSpec,
} from "@scout-for-lol/data";
import type { SocialGraphSuggestion } from "#src/lib/teammates/social-graph.ts";
import {
  buildExcludeAramFilters,
  hasSetupPermission,
  parseSetupCustomId,
  type SetupSeedAccount,
  type SetupSession,
} from "#src/discord/setup/setup-session.ts";
import { buildSuggestionResponsePayload } from "#src/discord/setup/setup-ui.ts";
import {
  PERMISSION_DENIED_MESSAGE,
  SESSION_EXPIRED_MESSAGE,
  type SetupDeps,
  type SetupSelectInteraction,
} from "#src/discord/setup/setup-submissions.ts";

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

function collectSessionTakenAliases(
  session: SetupSession,
  selectedSuggestions: readonly SocialGraphSuggestion[],
  currentPuuid: LeaguePuuid,
): Set<string> {
  const taken = new Set<string>(session.addedAliases);
  for (const seed of session.seedAccounts) {
    if (seed.puuid !== currentPuuid) taken.add(seed.alias);
  }
  // If multiple selected suggestions share the same preferred alias in one
  // batch, force disambiguation for all colliding selections.
  const aliasCounts = new Map<string, number>();
  for (const item of selectedSuggestions) {
    aliasCounts.set(
      item.suggestedAlias,
      (aliasCounts.get(item.suggestedAlias) ?? 0) + 1,
    );
  }
  for (const [alias, count] of aliasCounts.entries()) {
    if (count > 1) taken.add(alias);
  }
  return taken;
}

async function applySelectedSuggestion(params: {
  session: SetupSession;
  suggestion: SocialGraphSuggestion;
  alias: string;
  filters: SubscriptionFilterSpec | null;
  deps: SetupDeps;
}): Promise<{
  addedAlias?: string;
  skippedNote?: string;
  removePuuid?: LeaguePuuid;
}> {
  const { session, suggestion, alias, filters, deps } = params;
  const result = await deps.trackPlayer({
    guildId: session.guildId,
    channelId: session.channelId,
    region: suggestion.region,
    gameName: suggestion.gameName,
    tagLine: suggestion.tagLine,
    puuid: suggestion.puuid,
    alias,
    creatorDiscordId: session.userId,
    filters,
    source: "discord:setup-auto",
  });

  switch (result.kind) {
    case "created":
    case "subscription-already-exists": {
      const resolvedAlias =
        result.kind === "created" ? result.player.alias : result.playerAlias;
      recordSeedOnSession(session, {
        puuid: suggestion.puuid,
        region: suggestion.region,
        alias: resolvedAlias,
      });
      return { addedAlias: resolvedAlias, removePuuid: suggestion.puuid };
    }
    case "account-already-subscribed": {
      const otherChannels =
        !result.channelIds.includes(session.channelId) &&
        result.channelIds.length > 0
          ? ` in ${result.channelIds.map((id) => `<#${id}>`).join(", ")}`
          : "";
      return {
        skippedNote: `${suggestion.riotId} (already tracked as ${result.existingPlayerAlias}${otherChannels})`,
        removePuuid: suggestion.puuid,
      };
    }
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

function resolveSelectedSuggestions(
  suggestions: readonly SocialGraphSuggestion[],
  values: readonly string[],
): SocialGraphSuggestion[] {
  const suggestionByPuuid = new Map<string, SocialGraphSuggestion>(
    suggestions.map((suggestion) => [suggestion.puuid, suggestion]),
  );
  const selected: SocialGraphSuggestion[] = [];
  for (const puuid of values) {
    const suggestion = suggestionByPuuid.get(puuid);
    if (suggestion !== undefined) selected.push(suggestion);
  }
  return selected;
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

  const selectedSuggestions = resolveSelectedSuggestions(
    session.lastSuggestions,
    interaction.values,
  );

  const filters = session.excludeAram ? buildExcludeAramFilters() : null;
  const newlyAdded: string[] = [];
  const skippedNotes: string[] = [];
  const addedPuuids = new Set<LeaguePuuid>();
  const claimedInBatch = new Set<string>();

  for (const suggestion of selectedSuggestions) {
    const takenAliases = collectSessionTakenAliases(
      session,
      selectedSuggestions,
      suggestion.puuid,
    );
    for (const claimed of claimedInBatch) takenAliases.add(claimed);

    const safeAlias = disambiguateAlias({
      preferredAlias: suggestion.suggestedAlias,
      gameName: suggestion.gameName,
      tagLine: suggestion.tagLine,
      region: suggestion.region,
      takenAliases,
    });
    claimedInBatch.add(safeAlias);

    const outcome = await applySelectedSuggestion({
      session,
      suggestion,
      alias: safeAlias,
      filters,
      deps,
    });
    if (outcome.addedAlias !== undefined) {
      newlyAdded.push(outcome.addedAlias);
      claimedInBatch.add(outcome.addedAlias);
    }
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
