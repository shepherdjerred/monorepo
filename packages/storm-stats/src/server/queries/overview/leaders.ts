import type { Database } from "bun:sqlite";
import type { OverviewLeadersResponse } from "@shepherdjerred/storm-stats/shared/next/overview.ts";
import { topPlayers } from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import { sinceStatsStart } from "@shepherdjerred/storm-stats/server/next/rules/since-2026.ts";
import { loadSkinHashLookup } from "@shepherdjerred/storm-stats/server/queries/skin-hashes.ts";
import { msToHours } from "@shepherdjerred/storm-stats/server/time.ts";

const LISTED = 5;

type Row = { uuid: string; name: string; value: number };

export function loadOverviewLeaders(db: Database): OverviewLeadersResponse {
  const skinHashOf = loadSkinHashLookup(db);
  const ranked = (sql: string, shown: (value: number) => number = (v) => v) =>
    topPlayers(
      db,
      db
        .query<Row, []>(sql)
        .all()
        .map((row) => ({ ...row, value: Math.round(shown(row.value)) }))
        .filter(({ value }) => value > 0),
      LISTED,
    ).map((row) => ({ ...row, skinHash: skinHashOf(row.uuid) }));
  return {
    playtime: ranked(
      `SELECT p.uuid, p.name, SUM(s.connected_ms) AS value
       FROM sessions AS s JOIN players AS p ON p.uuid = s.player_uuid
       WHERE ${sinceStatsStart("s.started_at")}
       GROUP BY p.uuid
       ORDER BY value DESC, p.name, p.uuid`,
      msToHours,
    ),
    advancements: ranked(
      `SELECT p.uuid, p.name,
              a.advancements_storm_count + a.advancements_vanilla_count AS value
       FROM player_progression AS a JOIN players AS p ON p.uuid = a.player_uuid
       ORDER BY value DESC, p.name, p.uuid`,
    ),
    mobs: ranked(
      `SELECT uuid, name, mob_kills AS value FROM players
       ORDER BY value DESC, name, uuid`,
    ),
  };
}
