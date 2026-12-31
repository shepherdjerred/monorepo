/** Trips between worlds, and refusals in protected land. */
import type { Database } from "bun:sqlite";
import {
  MIN_WORLD_PLAYERS,
  type Days,
  type WorldId,
  type WorldsResponse,
} from "@shepherdjerred/storm-stats/shared/next/worlds.ts";
import { countedPlayers } from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import { addCalendarDays } from "@shepherdjerred/storm-stats/server/time.ts";
import { tally, worldId } from "./population.ts";

export type Trip = {
  readonly uuid: string;
  readonly day: string;
  readonly from: WorldId;
  readonly to: WorldId;
  readonly way: string;
};

/**
 * The days' trips from one shown world to another. A trip with either end in a
 * world left out is left out too, so no sum of trips gives that world away.
 */
export function shownTrips(
  db: Database,
  days: Days,
  shown: ReadonlyMap<WorldId, unknown>,
): Trip[] {
  if (days === null) return [];
  const rows = db
    .query<
      {
        uuid: string;
        day: string;
        source: string;
        target: string;
        way: string;
      },
      [string, string]
    >(
      `SELECT player_uuid AS uuid, pacific_day AS day, from_world AS source,
         to_world AS target, COALESCE(route, cause) AS way
       FROM world_changes WHERE pacific_day BETWEEN ?1 AND ?2`,
    )
    .all(days.from, days.to);
  return countedPlayers(rows).flatMap(({ uuid, day, source, target, way }) => {
    const from = worldId(source);
    const to = worldId(target);
    if (from === null || to === null || from === to) return [];
    if (!shown.has(from) || !shown.has(to)) return [];
    return [{ uuid, day, from, to, way }];
  });
}

/** The days a trip could have been recorded on. */
function recordedDays(db: Database, days: Exclude<Days, null>): string[] {
  const first = db
    .query<{ day: string | null }, []>(
      "SELECT MIN(pacific_day) AS day FROM world_changes",
    )
    .get()?.day;
  if (first === undefined || first === null) return [];
  const recorded: string[] = [];
  let day = first > days.from ? first : days.from;
  while (day <= days.to) {
    recorded.push(day);
    day = addCalendarDays(day, 1);
  }
  return recorded;
}

export function travelSummary(
  db: Database,
  days: Days,
  trips: readonly Trip[],
): WorldsResponse["travel"] {
  if (days === null || trips.length === 0) return null;
  const travellers = new Set(trips.map(({ uuid }) => uuid)).size;
  const perDay = new Map(
    tally(trips, ({ day }) => day).map(({ key, total }) => [key, total]),
  );
  return {
    trips: trips.length,
    travellers: travellers < MIN_WORLD_PLAYERS ? null : travellers,
    stargate: trips.filter(({ way }) => way === "stargate").length,
    routes: tally(trips, ({ from, to }) => `${from} ${to}`)
      .slice(0, 8)
      .map(({ key, total }) => {
        const [from = "", to = ""] = key.split(" ");
        return { from: shownId(from), to: shownId(to), trips: total };
      }),
    ways: tally(trips, ({ way }) => way).map(({ key, total }) => ({
      way: key,
      trips: total,
    })),
    daily: recordedDays(db, days).map((day) => ({
      day,
      trips: perDay.get(day) ?? 0,
    })),
  };
}

function shownId(world: string): WorldId {
  const id = worldId(world);
  if (id === null) throw new Error(`Not a world with a page: ${world}`);
  return id;
}

export function blockedActions(
  db: Database,
  days: Days,
): WorldsResponse["blocked"] {
  if (days === null) return [];
  return db
    .query<{ action: string; count: number }, [string, string]>(
      `SELECT action, SUM(count) AS count FROM protection_denials
       WHERE pacific_day BETWEEN ?1 AND ?2
       GROUP BY action ORDER BY count DESC, action`,
    )
    .all(days.from, days.to);
}
