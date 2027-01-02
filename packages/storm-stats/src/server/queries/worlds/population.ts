/** Which days a figure covers, and which worlds had enough players in them. */
import type { Database } from "bun:sqlite";
import {
  WORLD_IDS,
  type Days,
  type WorldId,
} from "@shepherdjerred/storm-stats/shared/next/worlds.ts";
import {
  MIN_PEOPLE_FOR_PLACES,
  shownPlaces,
} from "@shepherdjerred/storm-stats/shared/next/shown-places.ts";
import { RECORDS_BEGAN_DAY } from "@shepherdjerred/storm-stats/server/next/rules/records-began.ts";
import { countedPlayers } from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import {
  addCalendarDays,
  toPacificDay,
} from "@shepherdjerred/storm-stats/server/time.ts";

/** The last `count` whole days, none before records began. */
export function lastDays(now: Date, count: number): Days {
  const to = addCalendarDays(toPacificDay(now), -1);
  if (to < RECORDS_BEGAN_DAY) return null;
  const from = addCalendarDays(to, 1 - count);
  return { from: from < RECORDS_BEGAN_DAY ? RECORDS_BEGAN_DAY : from, to };
}

export function worldId(world: string): WorldId | null {
  return WORLD_IDS.find((id) => id === world) ?? null;
}

export type Population = {
  readonly activeMs: number;
  readonly players: number;
};

type Played = { uuid: string; world: string; active: number };

/** Each counted player's active time in each world over the days. */
function played(db: Database, days: Exclude<Days, null>): Played[] {
  const rows = db
    .query<Played, [string, string]>(
      `SELECT player_uuid AS uuid, world, SUM(active_ms) AS active
       FROM session_intervals WHERE pacific_day BETWEEN ?1 AND ?2
       GROUP BY player_uuid, world HAVING active > 0`,
    )
    .all(days.from, days.to);
  return countedPlayers(rows);
}

/**
 * The worlds with enough players over the days. A world not in the set must not
 * appear in any figure on trips, deaths or counts for those days.
 */
export function shownWorlds(db: Database, days: Days): ReadonlySet<WorldId> {
  if (days === null) return new Set();
  const players = tally(played(db, days), ({ world }) => world);
  return new Set(
    players.flatMap(({ key, total }) => {
      const id = worldId(key);
      return id === null || total < MIN_PEOPLE_FOR_PLACES ? [] : [id];
    }),
  );
}

/**
 * The worlds whose hours are shown, by the rule Server's hours by world also
 * follows. The games' worlds are counted in the rule, then not listed.
 */
export function shownHours(
  db: Database,
  days: Days,
): ReadonlyMap<WorldId, Population> {
  if (days === null) return new Map();
  return new Map(
    shownPlaces(played(db, days), ({ world }) => world).flatMap(
      ({ key, active, players }) => {
        const id = worldId(key);
        return id === null
          ? []
          : [[id, { activeMs: active, players }] as const];
      },
    ),
  );
}

/** Whether a stored time falls on one of the days. */
export function onDays(days: Exclude<Days, null>): (at: string) => boolean {
  const known = new Map<string, string>();
  return (at) => {
    const hour = at.slice(0, 13);
    const day = known.get(hour) ?? toPacificDay(at);
    known.set(hour, day);
    return day >= days.from && day <= days.to;
  };
}

/** Adds up `amount` by key, largest first, ties by key. */
export function tally<T>(
  rows: readonly T[],
  key: (row: T) => string,
  amount: (row: T) => number = () => 1,
): { readonly key: string; readonly total: number }[] {
  const totals = new Map<string, number>();
  for (const row of rows) {
    totals.set(key(row), (totals.get(key(row)) ?? 0) + amount(row));
  }
  return [...totals]
    .map(([name, total]) => ({ key: name, total }))
    .toSorted((a, b) => b.total - a.total || a.key.localeCompare(b.key));
}
