import type { CompetitionWithCriteria } from "@scout-for-lol/data";
import {
  competitionGameVariantToString,
  getCompetitionStatus,
} from "@scout-for-lol/data";
import { EmbedBuilder } from "discord.js";
import { match } from "ts-pattern";
import type {
  RankedLeaderboardEntry,
  Standings,
} from "#src/league/competition/leaderboard-types.ts";
import {
  formatCriteriaDescription,
  formatScore,
  getStatusColor,
  getStatusText,
  getMedalEmoji,
} from "#src/discord/embeds/competition-format-helpers.ts";
import {
  postedName,
  standingsLines,
} from "#src/discord/embeds/standings-lines.ts";

/** Discord's limit for one field of an embed. */
const FIELD_VALUE_LIMIT = 1024;

function formatLeaderboardPlayerName(entry: RankedLeaderboardEntry): string {
  const name = postedName(entry.playerName);
  return entry.metadata?.["participantStatus"] === "LEFT"
    ? `${name} (left)`
    : name;
}

// ============================================================================
// Main Embed Generation Functions
// ============================================================================

/**
 * Generate a Discord embed for competition leaderboard
 *
 * Shows:
 * - Competition title and description
 * - Status with time information
 * - Participant count
 * - Top 10 leaderboard entries (or fewer if less participants), then the
 *   players of a rank competition who have no rank
 * - User's position if viewing user is specified and outside top 10
 * - Footer with criteria description and last updated time
 */
function createCompetitionHeaderEmbed(competition: CompetitionWithCriteria) {
  const status = getCompetitionStatus(competition);
  const embed = new EmbedBuilder()
    .setTitle(`🏆 ${competition.title}`)
    .setColor(getStatusColor(status));

  if (competition.description) {
    embed.setDescription(competition.description);
  }

  embed.addFields({
    name: "Status",
    value: getStatusText(status, competition),
    inline: true,
  });

  return { embed, status };
}

export function generateLeaderboardEmbed(
  competition: CompetitionWithCriteria,
  { entries: leaderboard, unrecorded }: Standings,
  viewingUserId?: string,
): EmbedBuilder {
  const { embed, status } = createCompetitionHeaderEmbed(competition);

  const participantCount = leaderboard.length + unrecorded.length;

  // Add participant count
  embed.addFields({
    name: "Participants",
    value: `${participantCount.toString()}/${competition.maxParticipants.toString()}`,
    inline: true,
  });

  // Add owner
  embed.addFields({
    name: "Owner",
    value: `<@${competition.ownerId}>`,
    inline: true,
  });

  // Add leaderboard standings
  const standingsTitle = match(status)
    .with("ACTIVE", () => "📊 Current Standings")
    .with("ENDED", () => "🎉 Final Standings")
    .with("CANCELLED", () => "📊 Standings (at cancellation)")
    .otherwise(() => "📊 Standings");

  const { lines, placedShown } = standingsLines(
    leaderboard.map((entry) => {
      const medal = getMedalEmoji(entry.rank);
      const score = formatScore(
        entry.score,
        competition.criteria,
        entry.metadata,
      );
      const isViewingUser =
        viewingUserId !== undefined &&
        viewingUserId.length > 0 &&
        entry.discordId === viewingUserId;
      const playerName = formatLeaderboardPlayerName(entry);
      const baseText = `${medal} **${entry.rank.toString()}.** ${playerName} - ${score}`;
      return isViewingUser ? `${baseText} 👤` : baseText;
    }),
    unrecorded.map(({ playerName }) => postedName(playerName)),
    { limit: FIELD_VALUE_LIMIT, status },
  );

  embed.addFields({
    name: standingsTitle,
    value:
      lines.length === 0
        ? "No participants have scores yet."
        : lines.join("\n"),
    inline: false,
  });

  if (leaderboard.length > placedShown) {
    embed.addFields({
      name: "\u{200B}",
      value: `(Showing top ${placedShown.toString()} of ${participantCount.toString()} participants)`,
      inline: false,
    });
  }

  // Add viewing user's position if they're outside top 10
  if (viewingUserId !== undefined && viewingUserId.length > 0) {
    const userEntry = leaderboard.find(
      (entry) => entry.discordId === viewingUserId,
    );
    if (userEntry && userEntry.rank > 10) {
      const score = formatScore(
        userEntry.score,
        competition.criteria,
        userEntry.metadata,
      );
      const playerName = formatLeaderboardPlayerName(userEntry);
      embed.addFields({
        name: "Your Position",
        value: `**${userEntry.rank.toString()}.** ${playerName} - ${score} 👤`,
        inline: false,
      });
    }
  }

  // Add footer with criteria description and timestamp
  const criteriaDescription = formatCriteriaDescription(competition.criteria);
  const timestamp = new Date().toLocaleString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
  embed.setFooter({
    text: `${competitionGameVariantToString(competition.gameVariant)} • ${criteriaDescription} • Updated ${timestamp}`,
  });

  return embed;
}

/**
 * Generate a Discord embed with detailed competition information
 */
export function generateCompetitionDetailsEmbed(
  competition: CompetitionWithCriteria,
): EmbedBuilder {
  const { embed } = createCompetitionHeaderEmbed(competition);

  embed.addFields({
    name: "Owner",
    value: `<@${competition.ownerId}>`,
    inline: true,
  });

  embed.addFields({
    name: "Channel",
    value: `<#${competition.channelId}>`,
    inline: true,
  });

  const visibilityText = match(competition.visibility)
    .with("OPEN", () => "Open to All")
    .with("INVITE_ONLY", () => "Invite Only")
    .with("SERVER_WIDE", () => "Server-Wide")
    .otherwise(() => competition.visibility);
  embed.addFields({ name: "Visibility", value: visibilityText, inline: true });

  embed.addFields({
    name: "Game version",
    value: competitionGameVariantToString(competition.gameVariant),
    inline: true,
  });

  embed.addFields({
    name: "Max Participants",
    value: competition.maxParticipants.toString(),
    inline: true,
  });

  const createdDate = competition.createdTime.toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
  embed.addFields({ name: "Created", value: createdDate, inline: true });

  embed.addFields({ name: "\u{200B}", value: "\u{200B}", inline: false });

  const criteriaDescription = formatCriteriaDescription(competition.criteria);
  embed.addFields({
    name: "📊 Ranking Criteria",
    value: criteriaDescription,
    inline: false,
  });

  if (competition.startDate && competition.endDate) {
    const startStr = competition.startDate.toLocaleDateString("en-US", {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
    const endStr = competition.endDate.toLocaleDateString("en-US", {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
    embed.addFields({
      name: "📅 Duration",
      value: `**Start:** ${startStr}\n**End:** ${endStr}`,
      inline: false,
    });
  } else if (competition.seasonId) {
    embed.addFields({
      name: "📅 Duration",
      value: `Season-based: ${competition.seasonId}`,
      inline: false,
    });
  }

  embed.setFooter({ text: `Competition ID: ${competition.id.toString()}` });
  embed.setTimestamp(new Date());

  return embed;
}
