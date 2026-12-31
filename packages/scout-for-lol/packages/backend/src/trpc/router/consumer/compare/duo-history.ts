import type { GuildMatchRow } from "#src/reports/duckdb/community/community-lake.ts";
import {
  groupMatches,
  isStandardFiveVsFive,
  ownersByPuuid,
  selectedRows,
} from "#src/trpc/router/consumer/community-insights.ts";
import type { MatchOwner } from "#src/trpc/router/consumer/match-owner.ts";
import { squadChemistry } from "#src/trpc/router/consumer/squad-chemistry.ts";

/**
 * A pair's shared history: games on one team (their squad chemistry) and games
 * on opposite teams, newest first. A remake has no winner and is left out.
 */
export function duoHistory(options: {
  players: readonly MatchOwner[];
  rows: GuildMatchRow[];
  playerIds: readonly [number, number];
}) {
  const [left, right] = options.playerIds;
  const ownerByPuuid = ownersByPuuid(options.players);
  const against = groupMatches(options.rows)
    .filter((match) => isStandardFiveVsFive(match))
    .flatMap((match) => {
      const rows = selectedRows(match, ownerByPuuid, new Set([left, right]));
      const leftRow = rows.get(left);
      const rightRow = rows.get(right);
      if (
        leftRow === undefined ||
        rightRow === undefined ||
        leftRow.team_id === rightRow.team_id ||
        leftRow.win === rightRow.win
      )
        return [];
      return [
        {
          matchId: match.id,
          at: match.at,
          winner: leftRow.win ? ("left" as const) : ("right" as const),
        },
      ];
    });
  return {
    together: squadChemistry({
      players: options.players,
      rows: options.rows,
      playerIds: [left, right],
    }),
    against,
  };
}
