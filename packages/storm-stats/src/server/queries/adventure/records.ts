import type { Database } from "bun:sqlite";
import { sinceStatsStart } from "@shepherdjerred/storm-stats/server/next/rules/since-2026.ts";
import type { AdventureRecord } from "@shepherdjerred/storm-stats/shared/next/adventure.ts";
import { byCount, people } from "./people.ts";

const HOUR_MS = 3_600_000;
const CM_PER_KM = 100_000;

/** Each query gives every player's `value`; the leader is picked here. */
const QUERIES: Readonly<Record<AdventureRecord["id"], string>> = {
  // Time actually playing, never time connected.
  playtime: `SELECT p.uuid, p.name,
      SUM(i.active_ms) * 1.0 / ${String(HOUR_MS)} AS value
    FROM session_intervals AS i JOIN players AS p ON p.uuid = i.player_uuid
    WHERE ${sinceStatsStart("i.pacific_day")}
    GROUP BY p.uuid`,
  elytra: `SELECT p.uuid, p.name,
      v.distance_elytra_cm * 1.0 / ${String(CM_PER_KM)} AS value
    FROM player_vanilla_stats AS v JOIN players AS p ON p.uuid = v.player_uuid`,
  fish: `SELECT p.uuid, p.name, v.fish_caught AS value
    FROM player_vanilla_stats AS v JOIN players AS p ON p.uuid = v.player_uuid`,
  trades: `SELECT p.uuid, p.name, v.villager_trades AS value
    FROM player_vanilla_stats AS v JOIN players AS p ON p.uuid = v.player_uuid`,
  mobs: `SELECT p.uuid, p.name,
      MAX(COALESCE(g.highest_mob_level_slain, 0), COALESCE(k.level, 0)) AS value
    FROM players AS p
    LEFT JOIN player_progression AS g ON g.player_uuid = p.uuid
    LEFT JOIN (
      SELECT killer_uuid, MAX(mob_level) AS level FROM combat_events
      WHERE combat_kind = 'pve_kill' AND ${sinceStatsStart("occurred_at")}
      GROUP BY killer_uuid
    ) AS k ON k.killer_uuid = p.uuid`,
  advancements: `SELECT p.uuid, p.name,
      g.advancements_storm_count + g.advancements_vanilla_count AS value
    FROM player_progression AS g JOIN players AS p ON p.uuid = g.player_uuid`,
};

export function queryRecords(db: Database): AdventureRecord[] {
  const who = people(db);
  const ids: readonly AdventureRecord["id"][] = [
    "playtime",
    "elytra",
    "fish",
    "trades",
    "mobs",
    "advancements",
  ];
  return ids.flatMap((id) => {
    const rows = db
      .query<{ uuid: string; name: string; value: number }, []>(QUERIES[id])
      .all()
      .filter(({ value }) => value > 0)
      .toSorted(byCount((row) => row.value));
    const [leader] = who.top(rows, 1);
    return leader === undefined
      ? []
      : [{ id, value: leader.value, player: who.player(leader) }];
  });
}
