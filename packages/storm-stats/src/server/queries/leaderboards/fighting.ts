import type { Database } from "bun:sqlite";
import { sinceStatsStart } from "@shepherdjerred/storm-stats/server/next/rules/since-2026.ts";
import { computeKdr } from "@shepherdjerred/storm-stats/server/time.ts";
import type { Entry } from "./entry.ts";

/** Each killer's most used weapon against players; a tie goes by name. */
function bestWeapons(db: Database): ReadonlyMap<string, string> {
  const rows = db
    .query<{ uuid: string; weapon: string }, []>(
      `SELECT killer_uuid AS uuid, weapon
       FROM combat_events
       WHERE combat_kind = 'pvp' AND killer_uuid IS NOT NULL
         AND ${sinceStatsStart("occurred_at")}
       GROUP BY killer_uuid, weapon
       ORDER BY COUNT(*) DESC, weapon`,
    )
    .all();
  const best = new Map<string, string>();
  for (const { uuid, weapon } of rows)
    if (!best.has(uuid)) best.set(uuid, weapon);
  return best;
}

export function kills(db: Database): Entry[] {
  const weapons = bestWeapons(db);
  return db
    .query<{ uuid: string; name: string; kills: number; deaths: number }, []>(
      `SELECT p.uuid, p.name,
              SUM(e.killer_uuid = p.uuid) AS kills,
              SUM(e.victim_uuid = p.uuid) AS deaths
       FROM combat_events AS e
       JOIN players AS p ON p.uuid IN (e.killer_uuid, e.victim_uuid)
       WHERE e.combat_kind = 'pvp' AND ${sinceStatsStart("e.occurred_at")}
       GROUP BY p.uuid`,
    )
    .all()
    .map(({ uuid, name, kills: count, deaths }) => ({
      uuid,
      name,
      value: count,
      tiebreak: [-deaths],
      details: {
        deaths,
        kdr: computeKdr(count, deaths),
        weapon: weapons.get(uuid) ?? null,
      },
    }));
}

/** The highest mob level each person has slain. */
export function mobs(db: Database): Entry[] {
  return db
    .query<{ uuid: string; name: string; level: number; slain: number }, []>(
      `SELECT p.uuid, p.name,
              MAX(COALESCE(g.highest_mob_level_slain, 0),
                  COALESCE(k.level, 0)) AS level,
              COALESCE(k.slain, 0) AS slain
       FROM players AS p
       LEFT JOIN player_progression AS g ON g.player_uuid = p.uuid
       LEFT JOIN (
         SELECT killer_uuid, MAX(mob_level) AS level, COUNT(*) AS slain
         FROM combat_events
         WHERE combat_kind = 'pve_kill' AND ${sinceStatsStart("occurred_at")}
         GROUP BY killer_uuid
       ) AS k ON k.killer_uuid = p.uuid`,
    )
    .all()
    .map(({ uuid, name, level, slain }) => ({
      uuid,
      name,
      value: level,
      tiebreak: [slain],
      details: { slain },
    }));
}
