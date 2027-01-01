/** Saved mob arena runs since 2026, shared by the three arena sections. */
import type { Database } from "bun:sqlite";
import {
  countedPlayers,
  topPlayers,
} from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import { sinceStatsStart } from "@shepherdjerred/storm-stats/server/next/rules/since-2026.ts";
import { knownPlayerName } from "@shepherdjerred/storm-stats/shared/player-name.ts";
import { playerView, sum } from "./people.ts";

/** Which runs: the Colosseum's waves and survival's rounds never mix. */
export type ArenaRuns =
  | { readonly mode: "classic"; readonly arenaId: "colosseum" }
  | { readonly mode: "survival"; readonly arenaId: string };

export type RunFighter = {
  readonly uuid: string;
  /** Empty when no real name is known, which keeps them out of rankings. */
  readonly name: string;
  /** Null for runs saved before classes, kills and deaths were recorded. */
  readonly arenaClass: string | null;
  readonly kills: number;
  readonly deaths: number;
  readonly vaults: number;
};

export type ArenaRun = {
  readonly runId: string;
  readonly endedAt: string;
  readonly durationMs: number;
  /** The furthest wave or round reached. */
  readonly reached: number;
  readonly won: boolean;
  readonly fighters: readonly RunFighter[];
};

/** Newest first. */
export function loadArenaRuns(db: Database, which: ArenaRuns): ArenaRun[] {
  const where = `r.mode = ? AND r.arena_id = ? AND ${sinceStatsStart("r.ended_at")}`;
  const runs = db
    .query<
      {
        runId: string;
        startedAt: string;
        endedAt: string;
        reached: number;
        victory: number;
      },
      [string, string]
    >(
      `SELECT r.run_id AS runId, r.started_at AS startedAt,
              r.ended_at AS endedAt, r.waves_cleared AS reached, r.victory
       FROM arena_runs r WHERE ${where}
       ORDER BY r.ended_at DESC, r.run_id`,
    )
    .all(which.mode, which.arenaId);
  const fighters = Map.groupBy(
    db
      .query<
        Omit<RunFighter, "name"> & {
          readonly runId: string;
          readonly rowName: string;
          readonly knownName: string | null;
        },
        [string, string]
      >(
        `SELECT rp.run_id AS runId, rp.player_uuid AS uuid,
                rp.player_name AS rowName, p.name AS knownName,
                rp.arena_class AS arenaClass, rp.kills, rp.deaths,
                rp.vaults_claimed AS vaults
         FROM arena_run_players rp
         JOIN arena_runs r ON r.run_id = rp.run_id
         LEFT JOIN players p ON p.uuid = rp.player_uuid
         WHERE ${where}
         ORDER BY rp.id`,
      )
      .all(which.mode, which.arenaId),
    (row) => row.runId,
  );
  return runs.map(({ runId, startedAt, endedAt, reached, victory }) => ({
    runId,
    endedAt,
    durationMs: Math.max(0, Date.parse(endedAt) - Date.parse(startedAt)),
    reached,
    won: victory === 1,
    fighters: (fighters.get(runId) ?? []).map(
      ({ rowName, knownName, runId: _, ...fighter }) => ({
        ...fighter,
        name:
          knownPlayerName(knownName, fighter.uuid) ??
          knownPlayerName(rowName, fighter.uuid) ??
          "",
      }),
    ),
  }));
}

type Appearance = RunFighter & { readonly run: ArenaRun };

/** Each listed person's appearances, newest first. */
export function appearancesByPlayer(
  db: Database,
  runs: readonly ArenaRun[],
): {
  readonly uuid: string;
  readonly name: string;
  readonly own: readonly Appearance[];
}[] {
  const all = runs.flatMap((run) =>
    run.fighters.map((fighter) => ({ ...fighter, run })),
  );
  const people = [...Map.groupBy(all, (entry) => entry.uuid)].map(
    ([uuid, own]) => ({ uuid, name: own[0]?.name ?? "", own }),
  );
  return topPlayers(db, people, people.length);
}

const FIGHTERS = 25;

/**
 * Class picks, and the people with the most kills, only from runs that
 * recorded a class.
 */
export function classNumbers(db: Database, runs: readonly ArenaRun[]) {
  const toPlayer = playerView(db);
  const classed = runs.map((run) => ({
    ...run,
    fighters: run.fighters.filter((fighter) => fighter.arenaClass !== null),
  }));
  const picks = Map.groupBy(
    countedPlayers(classed.flatMap((run) => run.fighters)),
    (fighter) => fighter.arenaClass?.toLowerCase() ?? "",
  );
  return {
    classes: [...picks]
      .map(([id, own]) => ({ id, picks: own.length }))
      .toSorted((a, b) => b.picks - a.picks || a.id.localeCompare(b.id)),
    fighters: appearancesByPlayer(db, classed)
      .map((person) => ({
        player: toPlayer(person),
        runs: person.own.length,
        kills: sum(person.own, (entry) => entry.kills),
        deaths: sum(person.own, (entry) => entry.deaths),
      }))
      .toSorted(
        (a, b) =>
          b.kills - a.kills || a.player.name.localeCompare(b.player.name),
      )
      .slice(0, FIGHTERS),
  };
}
