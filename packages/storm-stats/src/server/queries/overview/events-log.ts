/** Storm Shard forges and arena wins, which firsts and highlights share. */
import type { Database } from "bun:sqlite";
import type { OverviewPlayer } from "@shepherdjerred/storm-stats/shared/next/overview.ts";
import { countedPlayers } from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import { sinceStatsStart } from "@shepherdjerred/storm-stats/server/next/rules/since-2026.ts";

/** The highest tier a Storm Shard forge reaches. */
export const TOP_TIER = 5;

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

/**
 * Who reached each tier first since 2026, by tier. The Overview and Adventure
 * both credit a first from this, so they can't disagree.
 */
export function firstForges(db: Database): ReadonlyMap<number, Forge> {
  const first = new Map<number, Forge>();
  for (const forge of countedPlayers(loadForges(db)))
    if (!first.has(forge.tier)) first.set(forge.tier, forge);
  return first;
}

export type ArenaRun = {
  id: string;
  arena: string;
  mode: "classic" | "survival";
  at: string;
  waves: number;
  victory: number;
};

/** Finished runs since 2026, oldest first. */
export function loadArenaRuns(db: Database): ArenaRun[] {
  return db
    .query<ArenaRun, []>(
      `SELECT run_id AS id, arena_id AS arena, mode, ended_at AS at,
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

/**
 * The first time the Colosseum was cleared since 2026, which the Overview and
 * Adventure both show. It is the only arena with a final wave: a survival
 * arena is never "cleared". Undefined while nobody has; null when nobody who
 * did may be named.
 */
export function firstColosseumClear(
  db: Database,
  playerOf: (uuid: string) => OverviewPlayer | null,
):
  | {
      readonly at: string;
      readonly player: OverviewPlayer;
      /** Teammates besides `player`. */
      readonly others: number;
    }
  | null
  | undefined {
  const run = loadArenaRuns(db).find(
    ({ mode, arena, victory }) =>
      mode === "classic" && arena === "colosseum" && victory === 1,
  );
  if (run === undefined) return undefined;
  const team = runTeam(db, run.id, playerOf);
  return team === null
    ? null
    : { at: run.at, player: team.player, others: team.size - 1 };
}
