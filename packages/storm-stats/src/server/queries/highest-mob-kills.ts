import type { Database } from "bun:sqlite";
import type { HighestMobKillRow } from "@shepherdjerred/storm-stats/shared/gameplay-contract.ts";
import { loadSkinHashLookup } from "./skin-hashes.ts";

/**
 * Aggregates combat once, then joins. A per-player subquery here scanned every
 * mob kill for every player and blocked the server for minutes.
 */
export const HIGHEST_MOB_KILLS_SQL = `
  SELECT p.uuid, p.name, p.mob_kills,
         pr.highest_mob_level_slain AS prog_max,
         c.event_max
  FROM players p
  LEFT JOIN player_progression pr ON pr.player_uuid = p.uuid
  LEFT JOIN (
    SELECT killer_uuid, MAX(mob_level) AS event_max
    FROM combat_events
    WHERE combat_kind = 'pve_kill'
      AND killer_uuid IS NOT NULL
      AND mob_level IS NOT NULL
    GROUP BY killer_uuid
  ) c ON c.killer_uuid = p.uuid`;

export function queryHighestMobKills(db: Database): HighestMobKillRow[] {
  const rows = db
    .query<
      {
        uuid: string;
        name: string;
        prog_max: number | null;
        event_max: number | null;
        mob_kills: number;
      },
      []
    >(HIGHEST_MOB_KILLS_SQL)
    .all();

  const skinHashOf = loadSkinHashLookup(db);
  return rows
    .map((r) => ({
      uuid: r.uuid,
      name: r.name,
      skinHash: skinHashOf(r.uuid),
      highestMobLevel: Math.max(r.prog_max ?? 0, r.event_max ?? 0),
      mobKills: r.mob_kills,
    }))
    .filter((r) => r.highestMobLevel > 0)
    .sort(
      (a, b) =>
        b.highestMobLevel - a.highestMobLevel ||
        b.mobKills - a.mobKills ||
        a.name.localeCompare(b.name),
    )
    .slice(0, 20);
}
