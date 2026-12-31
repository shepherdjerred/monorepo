/** Storm Shard forges and arena wins, which firsts and highlights share. */
import type { Database } from "bun:sqlite";
import type { OverviewPlayer } from "@shepherdjerred/storm-stats/shared/next/overview.ts";
import { sinceStatsStart } from "@shepherdjerred/storm-stats/server/next/rules/since-2026.ts";

export type Forge = {
  id: string;
  at: string;
  uuid: string;
  material: string;
  tier: number;
};

/** Successful forges since 2026, oldest first. */
export function loadForges(db: Database): Forge[] {
  return db
    .query<Forge, []>(
      `SELECT event_id AS id, occurred_at AS at, player_uuid AS uuid,
              item_material AS material, to_tier AS tier
       FROM shard_events
       WHERE outcome = 'upgraded' AND ${sinceStatsStart("occurred_at")}
       ORDER BY occurred_at, event_id`,
    )
    .all();
}

export type ArenaRun = {
  id: string;
  arena: string;
  at: string;
  waves: number;
  victory: number;
};

/** Finished runs since 2026, oldest first. */
export function loadArenaRuns(db: Database): ArenaRun[] {
  return db
    .query<ArenaRun, []>(
      `SELECT run_id AS id, arena_id AS arena, ended_at AS at,
              waves_cleared AS waves, victory
       FROM arena_runs
       WHERE ${sinceStatsStart("ended_at")}
       ORDER BY ended_at, run_id`,
    )
    .all();
}

/**
 * The teammate a run is told about, the one with most kills who may be named,
 * and how big the team was. Null when nobody may be named.
 */
export function runTeam(
  db: Database,
  runId: string,
  playerOf: (uuid: string) => OverviewPlayer | null,
): { readonly player: OverviewPlayer; readonly size: number } | null {
  const team = db
    .query<{ uuid: string }, [string]>(
      `SELECT player_uuid AS uuid FROM arena_run_players WHERE run_id = ?
       ORDER BY kills DESC, player_name, player_uuid`,
    )
    .all(runId);
  for (const { uuid } of team) {
    const player = playerOf(uuid);
    if (player !== null) return { player, size: team.length };
  }
  return null;
}
