import type { Database } from "bun:sqlite";
import { sinceStatsStart } from "@shepherdjerred/storm-stats/server/next/rules/since-2026.ts";
import { safePercent } from "@shepherdjerred/storm-stats/server/time.ts";
import type { Entry } from "./entry.ts";

/** The game's own career records. */
export function searchAndDestroy(db: Database): Entry[] {
  return db
    .query<
      {
        uuid: string;
        name: string;
        matches: number;
        wins: number;
        kills: number;
        deaths: number;
        assists: number;
        streak: number;
        fired: number;
        hit: number;
      },
      []
    >(
      `SELECT p.uuid, p.name, g.rwf_matches AS matches, g.rwf_wins AS wins,
              g.rwf_kills AS kills, g.rwf_deaths AS deaths,
              COALESCE(d.assists, 0) AS assists,
              COALESCE(d.best_win_streak, 0) AS streak,
              COALESCE(d.shots_fired, 0) AS fired,
              COALESCE(d.shots_hit, 0) AS hit
       FROM player_gameplay AS g
       JOIN players AS p ON p.uuid = g.player_uuid
       LEFT JOIN player_rwf_detail AS d ON d.player_uuid = g.player_uuid
       WHERE g.rwf_matches > 0`,
    )
    .all()
    .map((row) => ({
      uuid: row.uuid,
      name: row.name,
      value: row.wins,
      tiebreak: [row.kills, row.matches],
      details: {
        matches: row.matches,
        kda: `${String(row.kills)}/${String(row.deaths)}/${String(row.assists)}`,
        winRate: safePercent(row.wins, row.matches),
        streak: row.streak,
        accuracy: row.fired === 0 ? null : safePercent(row.hit, row.fired),
      },
    }));
}

/**
 * Colosseum runs only. Survival arenas keep their rounds in the same column, so
 * both the mode and the arena are named.
 */
export function colosseum(db: Database): Entry[] {
  return db
    .query<
      {
        uuid: string;
        name: string;
        wave: number;
        runs: number;
        clears: number;
        vaults: number;
      },
      []
    >(
      `SELECT p.uuid, p.name, MAX(r.waves_cleared) AS wave,
              COUNT(DISTINCT r.run_id) AS runs, SUM(r.victory) AS clears,
              COALESCE(d.vaults_claimed, 0) AS vaults
       FROM arena_run_players AS a
       JOIN arena_runs AS r ON r.run_id = a.run_id
       JOIN players AS p ON p.uuid = a.player_uuid
       LEFT JOIN player_arena_detail AS d ON d.player_uuid = p.uuid
       WHERE r.mode = 'classic' AND r.arena_id = 'colosseum'
         AND ${sinceStatsStart("r.ended_at")}
       GROUP BY p.uuid`,
    )
    .all()
    .map((row) => ({
      uuid: row.uuid,
      name: row.name,
      value: row.wave,
      tiebreak: [row.clears, row.vaults],
      details: { runs: row.runs, clears: row.clears, vaults: row.vaults },
    }));
}

/** Experience across the survival arenas; the event is from the best one. */
export function survivalArena(db: Database): Entry[] {
  return db
    .query<
      {
        uuid: string;
        name: string;
        xp: number;
        runs: number;
        event: string | null;
      },
      []
    >(
      `SELECT p.uuid, p.name, SUM(s.xp) AS xp, SUM(s.runs) AS runs,
              (SELECT best.best_event FROM player_survival_arena AS best
               WHERE best.player_uuid = p.uuid
               ORDER BY best.xp DESC, best.arena_id LIMIT 1) AS event
       FROM player_survival_arena AS s
       JOIN players AS p ON p.uuid = s.player_uuid
       GROUP BY p.uuid`,
    )
    .all()
    .map(({ uuid, name, xp, runs, event }) => ({
      uuid,
      name,
      value: xp,
      tiebreak: [runs],
      details: { runs, event },
    }));
}

export function crystals(db: Database): Entry[] {
  return db
    .query<
      { uuid: string; name: string; crystals: number; credits: number },
      []
    >(
      `SELECT p.uuid, p.name, g.crystals, g.rwf_credits AS credits
       FROM player_gameplay AS g
       JOIN players AS p ON p.uuid = g.player_uuid`,
    )
    .all()
    .map((row) => ({
      uuid: row.uuid,
      name: row.name,
      value: row.crystals,
      tiebreak: [row.credits],
      details: { credits: row.credits },
    }));
}
