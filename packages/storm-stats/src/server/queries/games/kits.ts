import type { Database } from "bun:sqlite";
import { safePercent } from "@shepherdjerred/storm-stats/server/time.ts";
import { topPlayers } from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import type {
  KitRow,
  PlayerValue,
} from "@shepherdjerred/storm-stats/shared/next/games.ts";
import { careerRows } from "./search-and-destroy.ts";
import { playerView, sum, totalsByPlayer, type ScoreLine } from "./people.ts";

export function queryKits(
  db: Database,
  lines: readonly ScoreLine[],
): { scoreboards: number; kits: KitRow[]; owned: PlayerValue[] } {
  const toPlayer = playerView(db);
  const withKit = lines.filter((line) => line.kit !== null);
  const kits = [...Map.groupBy(withKit, (line) => line.kit ?? "").entries()]
    .map(([kit, own]): KitRow => {
      const fired = sum(own, (line) => line.shots_fired);
      const [best] = topPlayers(
        db,
        totalsByPlayer(own, (line) => line.kills),
        1,
      );
      return {
        kit,
        matches: own.length,
        wins: own.filter((line) => line.outcome === "WIN").length,
        kills: sum(own, (line) => line.kills),
        damageDealt: sum(own, (line) => line.damage_dealt),
        accuracyPercent:
          fired === 0
            ? null
            : safePercent(
                sum(own, (line) => line.shots_hit),
                fired,
              ),
        best: best === undefined || best.value === 0 ? null : toPlayer(best),
      };
    })
    .toSorted((a, b) => b.matches - a.matches || a.kit.localeCompare(b.kit));
  const owned = careerRows(db)
    .filter((row) => row.kitsOwned > 0)
    .toSorted((a, b) => b.kitsOwned - a.kitsOwned)
    .slice(0, 10)
    .map((row) => ({ player: toPlayer(row), value: row.kitsOwned }));
  return {
    scoreboards: new Set(lines.map((line) => line.match_id)).size,
    kits,
    owned,
  };
}
