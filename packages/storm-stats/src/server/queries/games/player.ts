import { namedPlayers } from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import { ratio, sum, type ScoreLine } from "./people.ts";

/** How often each value appears, the most common first. */
function tally(
  lines: readonly ScoreLine[],
  key: (line: ScoreLine) => string,
): [string, number][] {
  return [...Map.groupBy(lines, key).entries()]
    .map(([name, own]): [string, number] => [name, own.length])
    .toSorted(([a, x], [b, y]) => y - x || a.localeCompare(b));
}

/** A named person's saved scoreboards, or null when they have none. */
export function queryPlayerLookup(lines: readonly ScoreLine[], uuid: string) {
  // A player's own career, so they are shown even if they have since left.
  const own = namedPlayers(lines.filter((line) => line.uuid === uuid));
  if (own.length === 0) return null;
  const perMatch = (value: (line: ScoreLine) => number) =>
    ratio(sum(own, value), own.length);
  return {
    scoreboards: own.length,
    kits: tally(
      own.filter((line) => line.kit !== null),
      (line) => line.kit ?? "",
    )
      .slice(0, 5)
      .map(([kit, matches]) => ({ kit, matches })),
    maps: tally(own, (line) => line.map_id)
      .slice(0, 5)
      .map(([mapId, matches]) => ({ mapId, matches })),
    perMatch: {
      kills: perMatch((line) => line.kills),
      assists: perMatch((line) => line.assists),
      damageDealt: perMatch((line) => line.damage_dealt),
      damageTaken: perMatch((line) => line.damage_taken),
      timeAliveMs: perMatch((line) => line.time_alive_ms),
    },
  };
}
