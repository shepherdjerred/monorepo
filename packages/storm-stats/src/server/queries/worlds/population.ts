/** Which days a figure covers, and which worlds had enough players in them. */
import type { Database } from "bun:sqlite";
import {
  MIN_WORLD_PLAYERS,
  WORLD_IDS,
  type Days,
  type WorldId,
} from "@shepherdjerred/storm-stats/shared/next/worlds.ts";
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

/**
 * Each world's active time and players over the days, for worlds with enough
 * players. A world not in the map must not appear in any figure for those days.
 */
export function shownWorlds(
  db: Database,
  days: Days,
): ReadonlyMap<WorldId, Population> {
  if (days === null) return new Map();
  const rows = db
    .query<{ uuid: string; world: string; ms: number }, [string, string]>(
      `SELECT player_uuid AS uuid, world, SUM(active_ms) AS ms
       FROM session_intervals WHERE pacific_day BETWEEN ?1 AND ?2
       GROUP BY player_uuid, world HAVING ms > 0`,
    )
    .all(days.from, days.to);
  const worlds = new Map<WorldId, { activeMs: number; players: number }>();
  for (const { world, ms } of countedPlayers(rows)) {
    const id = worldId(world);
    if (id === null) continue;
    const total = worlds.get(id) ?? { activeMs: 0, players: 0 };
    worlds.set(id, {
      activeMs: total.activeMs + ms,
      players: total.players + 1,
    });
  }
  return new Map(
    [...worlds].filter(([, { players }]) => players >= MIN_WORLD_PLAYERS),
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
