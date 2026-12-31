import type { Database } from "bun:sqlite";
import type { MapRow } from "@shepherdjerred/storm-stats/shared/next/games.ts";
import { loadMatches, mostKills } from "./matches.ts";
import { playerView, ratio, sum, type ScoreLine } from "./people.ts";

export function queryMaps(db: Database, lines: readonly ScoreLine[]): MapRow[] {
  const toPlayer = playerView(db);
  const byMap = Map.groupBy(lines, (line) => line.map_id);
  return [...Map.groupBy(loadMatches(db), (match) => match.map_id).entries()]
    .map(([mapId, matches]): MapRow => {
      const own = byMap.get(mapId) ?? [];
      const won = matches.flatMap((match) =>
        match.winner_team === null ? [] : [match.winner_team.toUpperCase()],
      );
      return {
        mapId,
        matches: matches.length,
        teamWins: [...Map.groupBy(won, (team) => team).entries()].map(
          ([team, wins]) => ({ team, wins: wins.length }),
        ),
        noWinner: matches.length - won.length,
        averageDurationMs: Math.round(
          ratio(
            sum(matches, (match) => match.duration_ms),
            matches.length,
          ),
        ),
        killsPerMatch: ratio(
          sum(own, (line) => line.kills),
          matches.length,
        ),
        mostKills: mostKills(own, toPlayer),
      };
    })
    .toSorted(
      (a, b) => b.matches - a.matches || a.mapId.localeCompare(b.mapId),
    );
}
