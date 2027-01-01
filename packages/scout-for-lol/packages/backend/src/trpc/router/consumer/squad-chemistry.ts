import type { GuildMatchRow } from "#src/reports/duckdb/community/community-lake.ts";
import {
  groupMatches,
  isStandardFiveVsFive,
  ownersByPuuid,
  selectedRows,
} from "#src/trpc/router/consumer/community-insights.ts";
import type { MatchOwner } from "#src/trpc/router/consumer/match-owner.ts";

export function squadChemistry(options: {
  players: readonly MatchOwner[];
  rows: GuildMatchRow[];
  playerIds: number[];
}) {
  const selected = new Set(options.playerIds);
  const ownerByPuuid = ownersByPuuid(options.players);
  const shared = groupMatches(options.rows)
    .filter((match) => isStandardFiveVsFive(match))
    .flatMap((match) => {
      const teamByPlayer = selectedRows(match, ownerByPuuid, selected);
      if (teamByPlayer.size !== selected.size) return [];
      const participants = [...teamByPlayer.values()];
      const teamId = participants[0]?.team_id;
      if (
        teamId === undefined ||
        !participants.every((participant) => participant.team_id === teamId)
      )
        return [];
      return [
        { matchId: match.id, at: match.at, win: participants[0]?.win ?? false },
      ];
    });
  return {
    games: shared.length,
    wins: shared.filter((match) => match.win).length,
    lowSample: shared.length < 3,
    matches: shared.slice(0, 20),
  };
}
