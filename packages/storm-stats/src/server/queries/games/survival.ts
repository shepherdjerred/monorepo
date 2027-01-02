import type { Database } from "bun:sqlite";
import { topPlayers } from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import { pageLeaderboard } from "@shepherdjerred/storm-stats/server/queries/minigames-pages.ts";
import type { MinigamesQuery } from "@shepherdjerred/storm-stats/shared/minigames.ts";
import type { SurvivalArenaId } from "@shepherdjerred/storm-stats/shared/next/games/arena-schema.ts";
import type { Survival } from "@shepherdjerred/storm-stats/shared/next/games/runs.ts";
import {
  appearancesByPlayer,
  classNumbers,
  loadArenaRuns,
  type ArenaRun,
} from "./arena-runs.ts";
import { playerView, sum, type ToPlayer } from "./people.ts";
import { latestRuns, survivalTotals } from "./survival-runs.ts";

const BEST = 10;
/** The first round of each band after the first. */
const BANDS = [4, 7, 10, 13];

/** Each person's furthest run here, and who else was in it. */
function bestRounds(
  db: Database,
  runs: readonly ArenaRun[],
  toPlayer: ToPlayer,
): Survival["bestRounds"] {
  return appearancesByPlayer(db, runs)
    .flatMap((person) => {
      const [best] = person.own.toSorted(
        (a, b) =>
          b.run.reached - a.run.reached ||
          a.run.endedAt.localeCompare(b.run.endedAt),
      );
      return best === undefined || best.run.reached === 0
        ? []
        : [
            {
              player: toPlayer(person),
              round: best.run.reached,
              others: best.run.fighters.length - 1,
              endedAt: best.run.endedAt,
            },
          ];
    })
    .toSorted((a, b) => b.round - a.round || a.endedAt.localeCompare(b.endedAt))
    .slice(0, BEST)
    .map(({ endedAt: _, ...row }) => row);
}

function endRounds(runs: readonly ArenaRun[]): number[] {
  const counts = Array.from({ length: BANDS.length + 1 }, () => 0);
  for (const run of runs) {
    const band = BANDS.filter((first) => run.reached >= first).length;
    counts[band] = (counts[band] ?? 0) + 1;
  }
  return counts;
}

/** "round_12" as the server writes it. */
function roundOf(event: string | null): number | null {
  if (event === null) return null;
  const round = /^round_(?<round>\d+)$/u.exec(event)?.groups?.["round"];
  if (round === undefined) throw new Error(`Unknown survival event: ${event}`);
  return Number(round);
}

/** Each person's survival career over both arenas, most XP first. */
function progress(db: Database) {
  const rows = db
    .query<
      {
        uuid: string;
        name: string;
        runs: number;
        xp: number;
        event: string | null;
      },
      []
    >(
      `SELECT s.player_uuid AS uuid, p.name, s.runs, s.xp,
              s.best_event AS event
       FROM player_survival_arena s
       JOIN players p ON p.uuid = s.player_uuid`,
    )
    .all();
  const people = [...Map.groupBy(rows, (row) => row.uuid)].map(
    ([uuid, own]) => {
      const rounds = own.flatMap((row) => roundOf(row.event) ?? []);
      return {
        uuid,
        name: own[0]?.name ?? "",
        runs: sum(own, (row) => row.runs),
        xp: sum(own, (row) => row.xp),
        // Old leaderboard links sort by this name.
        bestWave: rounds.length === 0 ? null : Math.max(...rounds),
      };
    },
  );
  const ranked = people.toSorted(
    (a, b) => b.xp - a.xp || b.runs - a.runs || a.name.localeCompare(b.name),
  );
  return topPlayers(db, ranked, ranked.length);
}

export function querySurvival(
  db: Database,
  arenaId: SurvivalArenaId,
  query: MinigamesQuery,
): Survival {
  const toPlayer = playerView(db);
  const runs = loadArenaRuns(db, { mode: "survival", arenaId });
  // An old link's group named an arena; these rows cover both.
  const board = pageLeaderboard(progress(db), "survival", query, {
    score: (row) => row.xp,
  });
  const { classes, fighters } = classNumbers(db, runs);
  return {
    runs: runs.length,
    latest: latestRuns(db, arenaId, runs),
    totals: survivalTotals(db, arenaId),
    bestRounds: bestRounds(db, runs, toPlayer),
    endRounds: endRounds(runs),
    classes,
    fighters,
    progress: {
      rows: board.rows.map(({ uuid, name, runs: played, xp, bestWave }) => ({
        player: toPlayer({ uuid, name }),
        runs: played,
        bestRound: bestWave,
        xp,
      })),
      page: board.meta,
    },
  };
}
