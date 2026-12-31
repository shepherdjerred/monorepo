import type { Database } from "bun:sqlite";
import { pageLeaderboard } from "@shepherdjerred/storm-stats/server/queries/minigames-pages.ts";
import type { MinigamesQuery } from "@shepherdjerred/storm-stats/shared/minigames.ts";
import { ARENA_CATALOG } from "@shepherdjerred/storm-stats/shared/next/games/arenas.ts";
import type { Colosseum } from "@shepherdjerred/storm-stats/shared/next/games/runs.ts";
import {
  appearancesByPlayer,
  classNumbers,
  loadArenaRuns,
  type ArenaRun,
} from "./arena-runs.ts";
import { playerView, ratio, sum, type ToPlayer } from "./people.ts";

const LATEST = 25;

/** Past a wave: went further, or won on it. */
const beat = (run: ArenaRun, wave: number) =>
  run.reached > wave || (run.won && run.reached >= wave);

/** The furthest run; the earliest of equals. */
function record(
  db: Database,
  runs: readonly ArenaRun[],
  toPlayer: ToPlayer,
): Colosseum["record"] {
  const [best] = runs.toSorted(
    (a, b) => b.reached - a.reached || a.endedAt.localeCompare(b.endedAt),
  );
  if (best === undefined || best.reached === 0) return null;
  return {
    wave: best.reached,
    endedAt: best.endedAt,
    partySize: best.fighters.length,
    won: best.won,
    team: appearancesByPlayer(db, [best]).map((person) => toPlayer(person)),
  };
}

/** How many runs reached each wave, up to the final boss. */
function stillGoing(runs: readonly ArenaRun[]): Colosseum["stillGoing"] {
  const last = Math.max(...ARENA_CATALOG.colosseum.bosses.map((b) => b.wave));
  return Array.from(
    { length: last },
    (_, index) => runs.filter((run) => run.reached >= index + 1).length,
  );
}

/** Time against distance. A run with no length has no place on the chart. */
function paces(runs: readonly ArenaRun[]): Colosseum["paces"] {
  return runs
    .filter((run) => run.durationMs > 0)
    .map((run) => ({
      durationMs: run.durationMs,
      wave: run.reached,
      players: run.fighters.length,
    }))
    .toSorted((a, b) => a.durationMs - b.durationMs || a.wave - b.wave);
}

function teams(runs: readonly ArenaRun[]): Colosseum["teams"] {
  return [...Map.groupBy(runs, (run) => run.fighters.length)]
    .toSorted(([a], [b]) => a - b)
    .map(([players, own]) => ({
      players,
      runs: own.length,
      averageWave: ratio(
        sum(own, (run) => run.reached),
        own.length,
      ),
    }));
}

export function queryColosseum(db: Database, query: MinigamesQuery): Colosseum {
  const toPlayer = playerView(db);
  const runs = loadArenaRuns(db, { mode: "classic", arenaId: "colosseum" });
  const { bosses, vaults } = ARENA_CATALOG.colosseum;
  const people = appearancesByPlayer(db, runs).map((person) => {
    const own = person.own.map((entry) => entry.run);
    return {
      uuid: person.uuid,
      name: person.name,
      runs: own.length,
      bestWave: Math.max(...own.map((run) => run.reached)),
      averageWave: ratio(
        sum(own, (run) => run.reached),
        own.length,
      ),
      timeMs: sum(own, (run) => run.durationMs),
      lastRunAt: own[0]?.endedAt ?? "",
    };
  });
  const board = pageLeaderboard(
    people.toSorted(
      (a, b) =>
        b.bestWave - a.bestWave ||
        b.runs - a.runs ||
        a.name.localeCompare(b.name),
    ),
    "arena",
    query,
    { score: (row) => row.bestWave },
  );
  const { classes, fighters } = classNumbers(db, runs);
  const firstBoss = Math.min(...bosses.map((boss) => boss.wave));
  return {
    runs: runs.length,
    wavesFought: sum(runs, (run) => run.reached),
    timeMs: sum(runs, (run) => run.durationMs),
    vaultsClaimed: sum(
      runs.flatMap((run) => run.fighters),
      (fighter) => fighter.vaults,
    ),
    record: record(db, runs, toPlayer),
    bosses: bosses.map(({ wave, name }) => ({
      wave,
      name,
      reached: runs.filter((run) => run.reached >= wave).length,
      beat: runs.filter((run) => beat(run, wave)).length,
    })),
    stillGoing: stillGoing(runs),
    paces: paces(runs),
    beforeFirstBoss: runs.filter((run) => run.reached < firstBoss).length,
    teams: teams(runs),
    vaults: vaults.map(({ wave, crystals }) => ({
      wave,
      crystals,
      runs: runs.filter((run) => beat(run, wave)).length,
    })),
    players: {
      rows: board.rows.map(({ uuid, name, ...row }) => ({
        player: toPlayer({ uuid, name }),
        ...row,
      })),
      page: board.meta,
    },
    classes,
    fighters,
    latest: runs.slice(0, LATEST).map((run) => ({
      runId: run.runId,
      endedAt: run.endedAt,
      wave: run.reached,
      durationMs: run.durationMs,
      partySize: run.fighters.length,
      won: run.won,
    })),
  };
}
