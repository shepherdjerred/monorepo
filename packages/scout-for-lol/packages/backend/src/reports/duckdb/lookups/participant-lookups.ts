import type { LakeFiles, SqlFragment } from "#src/reports/duckdb/lake.ts";
import { formLookup } from "#src/reports/duckdb/lookups/form-lookup.ts";
import { loadoutLookup } from "#src/reports/duckdb/loadout-sql.ts";
import { seq } from "#src/reports/duckdb/sql-fragment.ts";

/**
 * The facts a participant row lacks and looks up by key, each joined only when
 * a query names it: its team's kills, the LP the game was worth, how it
 * compares with the player's earlier games, and the names of its runes, spells
 * and items.
 *
 * Every lookup is a LEFT JOIN on a key that is unique in its CTE, so it can
 * add a value to a row but never add or drop one.
 */
type ParticipantLookup = {
  readonly cte: SqlFragment;
  readonly joins: string;
  readonly items: readonly string[];
};

/** One row per (match, team), grouped so the join cannot fan a row out. */
function teamLookup(teams: SqlFragment): ParticipantLookup {
  return {
    cte: seq(
      "team_dim AS (SELECT match_id, team_id, any_value(champion_kills) AS team_champion_kills FROM (",
      teams,
      ") GROUP BY match_id, team_id)",
    ),
    joins:
      " LEFT JOIN team_dim t ON t.match_id = m.match_id AND t.team_id = m.team_id",
    items: ["t.team_champion_kills AS team_champion_kills"],
  };
}

/** One row per (match, account): a match is played in one queue. */
function rankChangeLookup(rankChanges: SqlFragment): ParticipantLookup {
  return {
    cte: seq(
      "rank_change_dim AS (SELECT match_id, puuid, any_value(lp_change) AS lp_change FROM (",
      rankChanges,
      ") GROUP BY match_id, puuid)",
    ),
    joins:
      " LEFT JOIN rank_change_dim rc ON rc.match_id = m.match_id AND rc.puuid = m.puuid",
    items: ["rc.lp_change AS lp_change"],
  };
}

export function participantLookups(input: {
  files: LakeFiles;
  playerForm?: boolean | undefined;
  teamDimension?: SqlFragment | undefined;
  rankChanges?: SqlFragment | undefined;
  loadoutNames?: ReadonlySet<string> | undefined;
}): ParticipantLookup[] {
  const { teamDimension, rankChanges, loadoutNames } = input;
  return [
    ...(teamDimension === undefined ? [] : [teamLookup(teamDimension)]),
    ...(rankChanges === undefined ? [] : [rankChangeLookup(rankChanges)]),
    ...(input.playerForm === true ? [formLookup(input.files)] : []),
    ...(loadoutNames === undefined || loadoutNames.size === 0
      ? []
      : [loadoutLookup(loadoutNames)]),
  ];
}
