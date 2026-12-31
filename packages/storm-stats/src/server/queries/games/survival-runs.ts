/** Settlement and Rustworks runs one by one, and what they add up to. */
import type { Database } from "bun:sqlite";
import { z } from "zod";
import { countedPlayers } from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import { sinceStatsStart } from "@shepherdjerred/storm-stats/server/next/rules/since-2026.ts";
import type { SurvivalArenaId } from "@shepherdjerred/storm-stats/shared/next/games/arena-schema.ts";
import type {
  Survival,
  SurvivalTotals,
} from "@shepherdjerred/storm-stats/shared/next/games/runs.ts";
import { appearancesByPlayer, type ArenaRun } from "./arena-runs.ts";
import { playerView } from "./people.ts";

const LATEST = 20;
/** Fewer runs than this, and a total of causes is close to one run's. */
const RUNS_FOR_CAUSES = 5;

const WHERE = `r.mode = 'survival' AND r.arena_id = ? AND ${sinceStatsStart("r.ended_at")}`;

const EndingSchema = z.enum(["fallen", "left"]).nullable();
const CountsSchema = z.record(z.string(), z.number().int().positive());
const DistrictsSchema = z.array(z.string());

function endings(db: Database, arenaId: SurvivalArenaId) {
  return db
    .query<
      { runId: string; ending: string | null; districts: string | null },
      [string]
    >(
      `SELECT r.run_id AS runId, r.ending, r.districts_json AS districts
       FROM arena_runs r WHERE ${WHERE}`,
    )
    .all(arenaId)
    .map((row) => ({
      runId: row.runId,
      ending: EndingSchema.parse(row.ending),
      districts:
        row.districts === null
          ? []
          : DistrictsSchema.parse(JSON.parse(row.districts)),
    }));
}

export function latestRuns(
  db: Database,
  arenaId: SurvivalArenaId,
  runs: readonly ArenaRun[],
): Survival["latest"] {
  const toPlayer = playerView(db);
  const listed = new Set(appearancesByPlayer(db, runs).map(({ uuid }) => uuid));
  const ended = new Map(
    endings(db, arenaId).map(({ runId, ending }) => [runId, ending]),
  );
  return runs.slice(0, LATEST).map((run) => {
    const team = run.fighters.filter(({ uuid }) => listed.has(uuid));
    return {
      runId: run.runId,
      endedAt: run.endedAt,
      team: team.map((fighter) => toPlayer(fighter)),
      others: run.fighters.length - team.length,
      round: run.reached,
      ending: ended.get(run.runId) ?? null,
    };
  });
}

/** Adds up one JSON column of counts over everyone who counts. */
function added(
  rows: readonly { readonly json: string | null }[],
): [string, number][] {
  const totals = new Map<string, number>();
  for (const { json } of rows) {
    if (json === null) continue;
    for (const [key, value] of Object.entries(
      CountsSchema.parse(JSON.parse(json)),
    ))
      totals.set(key, (totals.get(key) ?? 0) + value);
  }
  return [...totals].toSorted(([a, x], [b, y]) => y - x || a.localeCompare(b));
}

export function survivalTotals(
  db: Database,
  arenaId: SurvivalArenaId,
): SurvivalTotals {
  const runs = endings(db, arenaId);
  const players = countedPlayers(
    db
      .query<
        {
          uuid: string;
          runId: string;
          spent: string | null;
          causes: string | null;
        },
        [string]
      >(
        `SELECT rp.player_uuid AS uuid, rp.run_id AS runId,
                rp.emeralds_spent_json AS spent,
                rp.death_causes_json AS causes
         FROM arena_run_players rp
         JOIN arena_runs r ON r.run_id = rp.run_id
         WHERE ${WHERE}`,
      )
      .all(arenaId),
  );
  const recorded = new Set(
    players.flatMap(({ runId, causes }) => (causes === null ? [] : [runId])),
  );
  const first = Map.groupBy(
    runs.flatMap(({ districts: [district] }) => district ?? []),
    (district) => district,
  );
  return {
    endings: {
      fallen: runs.filter(({ ending }) => ending === "fallen").length,
      left: runs.filter(({ ending }) => ending === "left").length,
    },
    emeraldsSpent: added(players.map(({ spent }) => ({ json: spent }))).map(
      ([on, emeralds]) => ({ on, emeralds }),
    ),
    openedFirst: [...first]
      .map(([district, own]) => ({ district, runs: own.length }))
      .toSorted(
        (a, b) => b.runs - a.runs || a.district.localeCompare(b.district),
      ),
    deathCauses:
      recorded.size < RUNS_FOR_CAUSES
        ? null
        : added(players.map(({ causes }) => ({ json: causes }))).map(
            ([cause, deaths]) => ({ cause, deaths }),
          ),
  };
}
