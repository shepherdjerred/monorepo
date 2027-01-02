/** What a started competition can no longer change, in one line. */
import {
  competitionQueueTypeToString,
  getChampionDisplayNameById,
  getSeasonById,
  type CompetitionCriteria,
  type CompetitionGameVariant,
  type CompetitionVisibility,
} from "@scout-for-lol/data";
import { COMPETITION_CRITERIA_OPTIONS } from "#src/lib/competitions/criteria-options.ts";
import { dateRange } from "#src/lib/competitions/when.ts";

const WHO: Readonly<Record<CompetitionVisibility, string>> = {
  OPEN: "Open to everyone",
  INVITE_ONLY: "Invite only",
  SERVER_WIDE: "Everyone is in",
};

function rule(criteria: CompetitionCriteria): string {
  if (criteria.type === "MOST_WINS_CHAMPION") {
    return `Most wins on ${getChampionDisplayNameById(criteria.championId)}`;
  }
  const label =
    COMPETITION_CRITERIA_OPTIONS.find(
      (option) => option.value === criteria.type,
    )?.label ?? criteria.type;
  if (criteria.type === "HIGHEST_WIN_RATE") {
    return `${label}, at least ${criteria.minGames.toString()} games`;
  }
  const combined =
    "aggregation" in criteria &&
    criteria.aggregation === "SUM" &&
    criteria.queues.length > 1;
  return combined ? `${label}, ranks combined` : label;
}

/** "December 9 to January 9 · Highest rank · Ranked Flex · Invite only". */
export function lockedSummary(
  competition: {
    seasonId: string | null;
    startDate: Date | string | null;
    endDate: Date | string | null;
    analysisTimezone: string;
    criteria: CompetitionCriteria;
    gameVariant: CompetitionGameVariant;
    visibility: CompetitionVisibility;
  },
  nowMs: number,
): string {
  const season =
    competition.seasonId === null
      ? undefined
      : getSeasonById(competition.seasonId);
  return [
    season?.displayName ?? dateRange(competition, nowMs),
    rule(competition.criteria),
    new Intl.ListFormat("en-US").format(
      competition.criteria.queues.map((queue) =>
        competitionQueueTypeToString(queue),
      ),
    ),
    WHO[competition.visibility],
    ...(competition.gameVariant === "CLASSIC" ? ["League Classic"] : []),
  ].join(" · ");
}
