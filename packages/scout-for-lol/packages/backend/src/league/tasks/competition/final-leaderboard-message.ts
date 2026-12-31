import type { CompetitionWithCriteria } from "@scout-for-lol/data";
import { z } from "zod";
import {
  postedName,
  standingsLines,
} from "#src/discord/embeds/standings-lines.ts";
import type {
  RankedLeaderboardEntry,
  Standings,
} from "#src/league/competition/leaderboard-types.ts";

/**
 * Format a leaderboard entry for display
 */
function formatLeaderboardEntry(entry: RankedLeaderboardEntry): string {
  let rankEmoji: string;
  switch (entry.rank) {
    case 1:
      rankEmoji = "🥇";
      break;
    case 2:
      rankEmoji = "🥈";
      break;
    case 3:
      rankEmoji = "🥉";
      break;
    default:
      rankEmoji = `${entry.rank.toString()}.`;
      break;
  }

  let scoreDisplay: string;

  const NumberScoreSchema = z.number();
  const RankScoreSchema = z.object({
    tier: z.string(),
    division: z.number(),
    lp: z.number(),
  });
  const ScoreSchema = z.union([NumberScoreSchema, RankScoreSchema]);

  const scoreValidation = ScoreSchema.safeParse(entry.score);

  if (!scoreValidation.success) {
    throw new Error(
      `Invalid score type in leaderboard entry: ${JSON.stringify(entry.score)}`,
    );
  }

  const numberScoreResult = NumberScoreSchema.safeParse(scoreValidation.data);
  if (numberScoreResult.success) {
    scoreDisplay = numberScoreResult.data.toString();
  } else {
    // It's a Rank object
    const rankScore = RankScoreSchema.parse(scoreValidation.data);
    scoreDisplay = `${rankScore.tier} ${rankScore.division.toString()} ${rankScore.lp.toString()} LP`;
  }

  const name = postedName(entry.playerName);
  const playerName =
    entry.metadata?.["participantStatus"] === "LEFT" ? `${name} (left)` : name;

  const resetNote = z.string().safeParse(entry.metadata?.["resetNote"]);
  return `${rankEmoji} **${playerName}** - ${scoreDisplay}${resetNote.success ? ` · ${resetNote.data}` : ""}`;
}

/** Discord's limit for one message, and room for the line that counts the rest. */
const MESSAGE_LIMIT = 2000;
const MORE_LINE_LENGTH = 60;

/**
 * Post final leaderboard to the competition's channel
 */
export function finalLeaderboardMessage(
  competition: CompetitionWithCriteria,
  { entries: leaderboard, unrecorded }: Standings,
  resetDay: string | undefined,
): string {
  const early =
    resetDay === undefined
      ? ""
      : `
Riot reset ranks on ${resetDay}, so this climb ended early. These are the standings from just before the reset.
`;
  const header = `🏆 **Competition Ended!**

**${competition.title}**
${early}
**Final Leaderboard:**
`;
  const thanks = "\n\nThank you for participating! 🎉";

  const { lines, placedShown } = standingsLines(
    leaderboard.map((entry) => formatLeaderboardEntry(entry)),
    unrecorded.map(({ playerName }) => `**${postedName(playerName)}**`),
    {
      limit: MESSAGE_LIMIT - header.length - thanks.length - MORE_LINE_LENGTH,
      status: "ENDED",
    },
  );
  if (lines.length === 0) {
    return `${header}\nNo participants completed the competition.${thanks}`;
  }
  const more = leaderboard.length - placedShown;
  const moreLine =
    more === 0
      ? ""
      : `\n\n_...and ${more.toString()} more ${more === 1 ? "participant" : "participants"} with a score_`;
  return `${header}\n${lines.join("\n")}${moreLine}${thanks}`;
}
