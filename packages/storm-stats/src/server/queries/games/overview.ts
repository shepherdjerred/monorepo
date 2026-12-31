import type { Database } from "bun:sqlite";
import {
  countedPlayers,
  topPlayers,
} from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import { toPacificDay } from "@shepherdjerred/storm-stats/server/time.ts";
import { sinceStatsStart } from "@shepherdjerred/storm-stats/server/next/rules/since-2026.ts";
import { loadMatches, matchSummaries } from "./matches.ts";
import { careerRows } from "./search-and-destroy.ts";
import { playerView, sum, type ScoreLine } from "./people.ts";

/** Mob arena runs in the Colosseum's mode, since 2026. */
const ARENA_RUNS = `r.mode = 'classic' AND ${sinceStatsStart("r.ended_at")}`;

function arenaTotals(db: Database): { runs: number; highestWave: number } {
  const row = db
    .query<{ runs: number; highestWave: number | null }, []>(
      `SELECT COUNT(*) AS runs, MAX(r.waves_cleared) AS highestWave
       FROM arena_runs r WHERE ${ARENA_RUNS}`,
    )
    .get();
  return { runs: row?.runs ?? 0, highestWave: row?.highestWave ?? 0 };
}

function vaultsClaimed(db: Database): number {
  const rows = db
    .query<{ uuid: string; vaults: number }, []>(
      "SELECT player_uuid AS uuid, vaults_claimed AS vaults FROM player_arena_detail",
    )
    .all();
  return sum(countedPlayers(rows), (row) => row.vaults);
}

/** Each named person's furthest run. */
function bestWaves(db: Database) {
  return db
    .query<{ uuid: string; name: string; value: number }, []>(
      `SELECT rp.player_uuid AS uuid,
              COALESCE(p.name, MAX(rp.player_name)) AS name,
              MAX(r.waves_cleared) AS value
       FROM arena_run_players rp
       JOIN arena_runs r ON r.run_id = rp.run_id
       LEFT JOIN players p ON p.uuid = rp.player_uuid
       WHERE ${ARENA_RUNS}
       GROUP BY rp.player_uuid
       HAVING value > 0
       ORDER BY value DESC, name, uuid`,
    )
    .all();
}

/** The furthest run of each Pacific day. */
function waveDays(db: Database) {
  const runs = db
    .query<{ endedAt: string; wave: number }, []>(
      `SELECT r.ended_at AS endedAt, r.waves_cleared AS wave
       FROM arena_runs r WHERE ${ARENA_RUNS}
       ORDER BY r.ended_at`,
    )
    .all();
  const best = new Map<string, number>();
  for (const { endedAt, wave } of runs) {
    const day = toPacificDay(endedAt);
    best.set(day, Math.max(best.get(day) ?? 0, wave));
  }
  return [...best].map(([day, wave]) => ({ day, wave }));
}

export function queryGamesOverview(db: Database, lines: readonly ScoreLine[]) {
  const toPlayer = playerView(db);
  const matches = loadMatches(db);
  const arena = arenaTotals(db);
  return {
    matches: matches.length,
    arenaRuns: arena.runs,
    highestWave: arena.highestWave,
    vaultsClaimed: vaultsClaimed(db),
    latest: matchSummaries(db, matches.slice(0, 6), lines),
    topKills: careerRows(db)
      .filter((row) => row.kills > 0)
      .toSorted((a, b) => b.kills - a.kills || a.name.localeCompare(b.name))
      .slice(0, 5)
      .map((row) => ({ player: toPlayer(row), value: row.kills })),
    topWaves: topPlayers(db, bestWaves(db), 5).map((row) => ({
      player: toPlayer(row),
      value: row.value,
    })),
    waveDays: waveDays(db),
  };
}
