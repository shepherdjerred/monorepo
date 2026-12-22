/**
 * Discord-native Automatic vs. Manual Setup button & top-level interaction
 * dispatcher (`scout-setup:` namespace).
 */

import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  type Interaction,
  type ModalBuilder,
} from "discord.js";
import { resolveSubscriptionPuuid } from "#src/lib/subscription/add.ts";
import { mergeSocialGraphSuggestions } from "#src/lib/teammates/social-graph-aggregate.ts";
import { expandSocialGraph } from "#src/lib/teammates/social-graph.ts";
import {
  trackSetupPlayer,
  updateSetupFilters,
} from "#src/discord/setup/setup-persistence.ts";
import { handleSetupSelectMenuWithDeps } from "#src/discord/setup/setup-select-menu.ts";
import {
  PERMISSION_DENIED_MESSAGE,
  SESSION_EXPIRED_MESSAGE,
  handleSetupModalSubmitWithDeps,
  type SetupComponents,
  type SetupDeps,
  type SetupModalInteraction,
  type SetupSelectInteraction,
} from "#src/discord/setup/setup-submissions.ts";
import {
  MAX_DISCORD_SELECT_OPTIONS,
  buildExcludeAramFilters,
  createSetupSessionStore,
  hasSetupPermission,
  isSetupCustomId,
  parseSetupCustomId,
  subscriptionsDashboardUrl,
  type PermissionContainer,
  type SetupSession,
} from "#src/discord/setup/setup-session.ts";
import {
  buildAutoSetupModal,
  buildManualSetupModal,
  buildSuggestionResponsePayload,
} from "#src/discord/setup/setup-ui.ts";
import { discordComponentsTotal } from "#src/metrics/index.ts";
import { createLogger } from "#src/logger.ts";

const logger = createLogger("discord-interactive-setup");

const defaultSessionStore = createSetupSessionStore();

export function clearSetupSessionsForTests(): void {
  defaultSessionStore.clear();
}

function defaultSetupDeps(): SetupDeps {
  return {
    sessions: defaultSessionStore,
    resolvePuuid: resolveSubscriptionPuuid,
    trackPlayer: trackSetupPlayer,
    updateFilters: updateSetupFilters,
    expandGraph: (input) => expandSocialGraph(input),
  };
}

export type SetupButtonInteraction = {
  customId: string;
  guildId: Interaction["guildId"];
  channelId: Interaction["channelId"];
  user: { id: string };
  memberPermissions: PermissionContainer | null;
  deferred: boolean;
  replied: boolean;
  showModal: (modal: ModalBuilder) => Promise<unknown>;
  reply: (options: {
    content: string;
    flags?: MessageFlags.Ephemeral;
  }) => Promise<unknown>;
  deferUpdate: () => Promise<unknown>;
  editReply: (options: {
    content: string;
    components?: SetupComponents;
  }) => Promise<unknown>;
  update: (options: {
    content: string;
    components?: ActionRowBuilder<ButtonBuilder>[];
  }) => Promise<unknown>;
};

async function handleDoneButton(
  interaction: SetupButtonInteraction,
  session: SetupSession,
  deps: SetupDeps,
): Promise<void> {
  deps.sessions.delete(session.guildId, session.userId);
  const trackedSummary =
    session.addedAliases.length > 0
      ? `Tracking **${session.addedAliases.length.toString()}** player${session.addedAliases.length === 1 ? "" : "s"} in <#${session.channelId}>: ${session.addedAliases.join(", ")}.`
      : `Setup finished for <#${session.channelId}>.`;
  const dashboardRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setLabel("Open Web Dashboard")
      .setStyle(ButtonStyle.Link)
      .setURL(subscriptionsDashboardUrl(session.guildId)),
  );
  await interaction.update({
    content: `✅ **Setup complete!** ${trackedSummary}\n\nManage channels, filters, reports, and competitions anytime on the web dashboard.`,
    components: [dashboardRow],
  });
}

async function handleToggleAramButton(
  interaction: SetupButtonInteraction,
  session: SetupSession,
  deps: SetupDeps,
): Promise<void> {
  await interaction.deferUpdate();
  session.excludeAram = !session.excludeAram;
  const filters = session.excludeAram ? buildExcludeAramFilters() : null;
  await deps.updateFilters({
    guildId: session.guildId,
    channelId: session.channelId,
    aliases: session.addedAliases,
    filters,
    actorDiscordId: session.userId,
  });
  deps.sessions.set(session);
  const statusLine = session.excludeAram
    ? "🚫 **ARAM / ARAM Mayhem excluded** for players tracked in this setup."
    : "🎮 **All queues included** for players tracked in this setup.";
  await interaction.editReply(
    buildSuggestionResponsePayload(session, statusLine),
  );
}

async function handleScanButton(
  interaction: SetupButtonInteraction,
  session: SetupSession,
  deps: SetupDeps,
): Promise<void> {
  await interaction.deferUpdate();
  const seedsToScan =
    session.unscannedSeeds.length > 0
      ? session.unscannedSeeds
      : session.seedAccounts;
  const graphResult = await deps.expandGraph({
    guildId: session.guildId,
    seedAccounts: seedsToScan,
    seenMatchIds: session.seenMatchIds,
    matchCountPerSeed: 50,
    maxNewRiotFetches: 60,
    topN: MAX_DISCORD_SELECT_OPTIONS,
  });

  if (graphResult.kind === "riot-unavailable") {
    await interaction.editReply(
      buildSuggestionResponsePayload(
        session,
        "⚠️ Match history is temporarily unavailable. Try again in a moment.",
      ),
    );
    return;
  }

  if (graphResult.kind === "no-matches") {
    session.unscannedSeeds = [];
    deps.sessions.set(session);
    await interaction.editReply(
      buildSuggestionResponsePayload(
        session,
        "ℹ️ No recent matches were found for those players.",
      ),
    );
    return;
  }

  session.seenMatchIds = [
    ...new Set([...session.seenMatchIds, ...graphResult.scannedMatchIds]),
  ];
  const trackedPuuids = new Set(session.seedAccounts.map((seed) => seed.puuid));
  const sessionAliases = new Set([
    ...session.addedAliases,
    ...session.seedAccounts.map((seed) => seed.alias),
  ]);
  session.lastSuggestions = mergeSocialGraphSuggestions(
    session.lastSuggestions,
    graphResult.suggestions,
    trackedPuuids,
    { topN: MAX_DISCORD_SELECT_OPTIONS, existingAliases: sessionAliases },
  );
  session.unscannedSeeds = [];
  deps.sessions.set(session);

  const statusLine = `🔍 Found **${session.lastSuggestions.length.toString()}** suggested teammate${session.lastSuggestions.length === 1 ? "" : "s"}.`;
  await interaction.editReply(
    buildSuggestionResponsePayload(session, statusLine),
  );
}

export async function handleSetupButton(
  interaction: SetupButtonInteraction,
  deps: SetupDeps = defaultSetupDeps(),
): Promise<void> {
  const action = parseSetupCustomId(interaction.customId);
  if (action === undefined) {
    discordComponentsTotal.inc({ namespace: "setup", status: "malformed" });
    await interaction.deferUpdate();
    return;
  }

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

  if (action === "auto") {
    await interaction.showModal(buildAutoSetupModal());
    return;
  }
  if (action === "manual") {
    await interaction.showModal(buildManualSetupModal());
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

  switch (action) {
    case "done":
      await handleDoneButton(interaction, session, deps);
      return;
    case "toggle-aram":
      await handleToggleAramButton(interaction, session, deps);
      return;
    case "scan":
      await handleScanButton(interaction, session, deps);
      return;
    case "modal-auto":
    case "modal-manual":
    case "select":
      return;
  }
}

export async function handleSetupModalSubmit(
  interaction: SetupModalInteraction,
  deps: SetupDeps = defaultSetupDeps(),
): Promise<void> {
  await handleSetupModalSubmitWithDeps(interaction, deps);
}

export async function handleSetupSelectMenu(
  interaction: SetupSelectInteraction,
  deps: SetupDeps = defaultSetupDeps(),
): Promise<void> {
  await handleSetupSelectMenuWithDeps(interaction, deps);
}

async function runSetupSafely(
  interaction: {
    deferred: boolean;
    replied: boolean;
    editReply: (opts: { content: string }) => Promise<unknown>;
    reply: (opts: {
      content: string;
      flags: MessageFlags.Ephemeral;
    }) => Promise<unknown>;
  },
  label: string,
  fallbackMessage: string,
  handler: () => Promise<void>,
): Promise<boolean> {
  try {
    await handler();
    discordComponentsTotal.inc({ namespace: "setup", status: "success" });
  } catch (error) {
    logger.error(`❌ Error handling ${label}:`, error);
    discordComponentsTotal.inc({ namespace: "setup", status: "error" });
    await (interaction.deferred || interaction.replied
      ? interaction.editReply({ content: fallbackMessage })
      : interaction.reply({
          content: fallbackMessage,
          flags: MessageFlags.Ephemeral,
        }));
  }
  return true;
}

/**
 * Top-level interaction dispatcher for `scout-setup:` buttons, modals, and
 * string select menus. Returns `true` if the interaction was claimed.
 */
export async function handleSetupInteraction(
  interaction: Interaction,
): Promise<boolean> {
  if (interaction.isButton() && isSetupCustomId(interaction.customId)) {
    return runSetupSafely(
      interaction,
      "setup button",
      "Something went wrong during setup. Please try clicking the button again.",
      () => handleSetupButton(interaction),
    );
  }
  if (interaction.isModalSubmit() && isSetupCustomId(interaction.customId)) {
    return runSetupSafely(
      interaction,
      "setup modal",
      "Something went wrong submitting setup. Please try again.",
      () => handleSetupModalSubmit(interaction),
    );
  }
  if (
    interaction.isStringSelectMenu() &&
    isSetupCustomId(interaction.customId)
  ) {
    return runSetupSafely(
      interaction,
      "setup select menu",
      "Something went wrong adding the selected teammates. Please try again.",
      () => handleSetupSelectMenu(interaction),
    );
  }
  return false;
}
