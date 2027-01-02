import {
  formatCalendarDayLabel,
  formatCount,
  formatInt,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { formatArenaInSentence } from "@shepherdjerred/storm-stats/shared/format/format-names.ts";
import { arenaHref } from "@shepherdjerred/storm-stats/shared/next/overview.ts";
import { daysAgo } from "@shepherdjerred/storm-stats/server/queries/overview/days.ts";
import {
  loadArenaRuns,
  runTeam,
  type ArenaRun,
} from "@shepherdjerred/storm-stats/server/queries/overview/events-log.ts";
import { playerLookup } from "@shepherdjerred/storm-stats/server/queries/overview/people.ts";
import { toPacificDay } from "@shepherdjerred/storm-stats/server/time.ts";
import type { Backdrop } from "@shepherdjerred/storm-stats/shared/next/overview-highlights.ts";
import type { HighlightSource } from "./candidate.ts";

const DAYS = 30;

/**
 * The Colosseum run that got furthest; the earlier one keeps a tie. Survival
 * stores rounds in the same column, so its runs never compete here.
 */
function recordRun(runs: readonly ArenaRun[]): ArenaRun | undefined {
  return runs
    .filter(
      ({ mode, arena, waves }) =>
        mode === "classic" && arena === "colosseum" && waves > 0,
    )
    .toSorted((a, b) => b.waves - a.waves || a.at.localeCompare(b.at))[0];
}

/** The Colosseum stands in Hearthland. */
const arenaBackdrop = (arena: string): Backdrop =>
  arena === "colosseum"
    ? { kind: "world", world: "world", fromAbove: false }
    : { kind: "season" };

export const recordHighlight: HighlightSource = (db) => {
  const run = recordRun(loadArenaRuns(db));
  if (run === undefined) return null;
  const team = runTeam(db, run.id, playerLookup(db));
  if (team === null) return null;
  const { player, size } = team;
  const day = toPacificDay(run.at);
  const who = size === 1 ? "A solo run" : `A team of ${formatInt(size)}`;
  return {
    kind: "record",
    day,
    highlight: {
      id: `record ${run.id}`,
      title: `${player.name} holds the Colosseum record`,
      text: `${who} reached wave ${formatInt(run.waves)} on ${formatCalendarDayLabel(day)}${run.victory === 1 ? " and won" : ""}.`,
      href: arenaHref(run.arena),
      action: "Mob arenas",
      player,
      backdrop: arenaBackdrop(run.arena),
      item: null,
    },
  };
};

/** The latest win, unless it is the record run, which already has its say. */
export const winHighlight: HighlightSource = (db, now) => {
  const runs = loadArenaRuns(db);
  const record = recordRun(runs)?.id;
  const since = daysAgo(now, DAYS);
  const run = runs.findLast(
    ({ id, at, victory }) => victory === 1 && at >= since && id !== record,
  );
  if (run === undefined) return null;
  const team = runTeam(db, run.id, playerLookup(db));
  if (team === null) return null;
  const { player, size } = team;
  const day = toPacificDay(run.at);
  return {
    kind: "win",
    day,
    highlight: {
      id: `win ${run.id}`,
      title: `${player.name}${size === 1 ? "" : "'s team"} beat ${formatArenaInSentence(run.arena)}`,
      text: `${size === 1 ? "Alone" : `${formatInt(size)} players`}, ${formatCount(run.waves, run.mode === "survival" ? "round" : "wave")}, on ${formatCalendarDayLabel(day)}.`,
      href: arenaHref(run.arena),
      action: "Mob arenas",
      player,
      backdrop: arenaBackdrop(run.arena),
      item: null,
    },
  };
};
