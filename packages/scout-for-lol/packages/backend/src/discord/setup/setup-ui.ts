/**
 * Discord UI component & modal builders for Automatic & Manual Setup.
 */

import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  LabelBuilder,
  ModalBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import { regionShortLabel } from "@scout-for-lol/data";
import { truncateDiscordMessage } from "#src/discord/utils/message.ts";
import {
  MAX_DISCORD_SELECT_OPTIONS,
  formatSetupCustomId,
  subscriptionsDashboardUrl,
  type SetupSession,
} from "#src/discord/setup/setup-session.ts";

export function buildWelcomeMessage(): string {
  return truncateDiscordMessage(`👋 **Thanks for adding Scout!**

Scout tracks your friends' League of Legends matches and delivers beautiful post-match reports right here in Discord.

**Get started:** open the dashboard at **https://scout-for-lol.com/app/** \
to add the players you want to track, pick channels, and set up \
competitions. Read the guide at https://scout-for-lol.com/docs/

You can also try \`/track\` for a simple one-channel setup, or use \`/help\` to see the lightweight commands.

Need help or want to report a bug? Use \`/help\` or DM Scout directly. Your message goes to the Scout team's private support inbox.`);
}

/**
 * Build the welcome / `/setup` button row:
 * `[⚡ Automatic Setup]` (Primary), `[🛠️ Manual Setup]` (Secondary), and
 * `[Open Web Dashboard]` (Link).
 */
export function buildWelcomeComponents(
  guildId: string | null | undefined,
): ActionRowBuilder<ButtonBuilder>[] {
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(formatSetupCustomId("auto"))
      .setLabel("⚡ Automatic Setup")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(formatSetupCustomId("manual"))
      .setLabel("🛠️ Manual Setup")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setLabel("Open Web Dashboard")
      .setStyle(ButtonStyle.Link)
      .setURL(subscriptionsDashboardUrl(guildId)),
  );
  return [row];
}

function buildRiotIdAndRegionLabels(): [LabelBuilder, LabelBuilder] {
  const riotIdInput = new TextInputBuilder()
    .setCustomId("riotId")
    .setStyle(TextInputStyle.Short)
    .setPlaceholder("Faker#KR1")
    .setRequired(true)
    .setMaxLength(100);
  const regionInput = new TextInputBuilder()
    .setCustomId("region")
    .setStyle(TextInputStyle.Short)
    .setPlaceholder("NA, EUW, EUNE, KR, BR...")
    .setRequired(true)
    .setMaxLength(32);

  return [
    new LabelBuilder()
      .setLabel("Riot ID (Name#TAG)")
      .setTextInputComponent(riotIdInput),
    new LabelBuilder()
      .setLabel("Region (e.g. EUW, NA, EUNE, KR, BR)")
      .setTextInputComponent(regionInput),
  ];
}

export function buildAutoSetupModal(): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(formatSetupCustomId("modal-auto"))
    .setTitle("Automatic Setup")
    .addLabelComponents(...buildRiotIdAndRegionLabels());
}

export function buildManualSetupModal(): ModalBuilder {
  const aliasInput = new TextInputBuilder()
    .setCustomId("alias")
    .setStyle(TextInputStyle.Short)
    .setPlaceholder("Leave blank to use Riot game name")
    .setRequired(false)
    .setMaxLength(100);

  return new ModalBuilder()
    .setCustomId(formatSetupCustomId("modal-manual"))
    .setTitle("Manual Setup")
    .addLabelComponents(
      ...buildRiotIdAndRegionLabels(),
      new LabelBuilder()
        .setLabel("Alias (optional)")
        .setTextInputComponent(aliasInput),
    );
}

function truncateLabel(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

export function buildSuggestionResponsePayload(
  session: SetupSession,
  statusLine: string,
): {
  content: string;
  components: (
    | ActionRowBuilder<StringSelectMenuBuilder>
    | ActionRowBuilder<ButtonBuilder>
  )[];
} {
  const trackedList =
    session.addedAliases.length > 0
      ? `**Tracking in <#${session.channelId}>:** ${session.addedAliases.join(", ")}`
      : `**Channel:** <#${session.channelId}>`;
  const aramStatus = session.excludeAram
    ? "ARAM / ARAM Mayhem excluded"
    : "All queues included";

  const suggestions = session.lastSuggestions.slice(
    0,
    MAX_DISCORD_SELECT_OPTIONS,
  );
  const components: (
    | ActionRowBuilder<StringSelectMenuBuilder>
    | ActionRowBuilder<ButtonBuilder>
  )[] = [];

  if (suggestions.length > 0) {
    const selectMenu = new StringSelectMenuBuilder()
      .setCustomId(formatSetupCustomId("select"))
      .setPlaceholder("Select teammates to track in this channel...")
      .setMinValues(1)
      .setMaxValues(suggestions.length)
      .addOptions(
        suggestions.map((suggestion) => {
          const gamesLabel =
            suggestion.gamesTogether === 1
              ? "1 game together"
              : `${suggestion.gamesTogether.toString()} games together`;
          const mutualSuffix =
            suggestion.sharedWithCount > 1
              ? ` · ${suggestion.sharedWithCount.toString()} friends`
              : "";
          const desc = `${gamesLabel}${mutualSuffix} · ${regionShortLabel(suggestion.region)}`;
          return new StringSelectMenuOptionBuilder()
            .setLabel(truncateLabel(suggestion.riotId, 100))
            .setValue(suggestion.puuid)
            .setDescription(truncateLabel(desc, 100));
        }),
      );
    components.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(selectMenu),
    );
  }

  const scanLabel =
    session.unscannedSeeds.length > 0
      ? `🔍 Find More Friends (${session.unscannedSeeds.length.toString()})`
      : "🔍 Find More Friends";

  const buttonRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(formatSetupCustomId("scan"))
      .setLabel(scanLabel)
      .setStyle(
        session.unscannedSeeds.length > 0
          ? ButtonStyle.Primary
          : ButtonStyle.Secondary,
      ),
    new ButtonBuilder()
      .setCustomId(formatSetupCustomId("toggle-aram"))
      .setLabel(
        session.excludeAram ? "🚫 Exclude ARAM: ON" : "🚫 Exclude ARAM: OFF",
      )
      .setStyle(
        session.excludeAram ? ButtonStyle.Primary : ButtonStyle.Secondary,
      ),
    new ButtonBuilder()
      .setCustomId(formatSetupCustomId("done"))
      .setLabel("✅ Done")
      .setStyle(ButtonStyle.Success),
  );
  components.push(buttonRow);

  const guidance =
    suggestions.length > 0
      ? "Pick teammates from the menu below to track them, then click **Find More Friends** to keep expanding your squad."
      : "No more suggested friends right now. Click **Done** or add more players on the web dashboard.";

  const content = [
    statusLine,
    `${trackedList} · ${aramStatus}`,
    "",
    guidance,
  ].join("\n");

  return { content, components };
}
