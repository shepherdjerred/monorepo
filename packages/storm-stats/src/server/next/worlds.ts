import type { Database } from "bun:sqlite";
import {
  WORLD_IDS,
  WORLDS_API_PATH,
  type WorldId,
  type WorldResponse,
  type WorldsResponse,
} from "@shepherdjerred/storm-stats/shared/next/worlds.ts";
import {
  lastDays,
  shownHours,
  shownWorlds,
  tally,
  worldId,
} from "@shepherdjerred/storm-stats/server/queries/worlds/population.ts";
import {
  blockedActions,
  shownTrips,
  travelSummary,
  type Trip,
} from "@shepherdjerred/storm-stats/server/queries/worlds/travel.ts";
import { places } from "@shepherdjerred/storm-stats/server/queries/worlds/places.ts";
import { weekDetail } from "@shepherdjerred/storm-stats/server/queries/worlds/week.ts";
import type { NextRead } from "./read.ts";

const MONTH = 30;
const WEEK = 7;

function worlds(db: Database, now: Date): WorldsResponse {
  const month = lastDays(now, MONTH);
  const week = lastDays(now, WEEK);
  const overMonth = shownHours(db, month);
  const overWeek = shownWorlds(db, week);
  const trips = shownTrips(db, week, overWeek);
  return {
    month,
    week,
    worlds: WORLD_IDS.map((id) => ({
      id,
      activeMs: overMonth.get(id)?.activeMs ?? null,
      tripsIn: some(trips.filter(({ to }) => to === id)),
      deaths:
        week !== null && overWeek.has(id)
          ? weekDetail(db, week, id).deaths
          : null,
    })),
    travel: travelSummary(db, week, trips),
    blocked: blockedActions(db, week),
  };
}

/** How many trips, or null when none are on a route that may be shown. */
function some(trips: readonly Trip[]): number | null {
  return trips.length === 0 ? null : trips.length;
}

/** The other ends of trips, busiest first. */
function ends(trips: readonly Trip[], end: "from" | "to") {
  return tally(trips, (trip) => trip[end]).flatMap(({ key, total }) => {
    const id = worldId(key);
    return id === null ? [] : [{ world: id, trips: total }];
  });
}

function worldDetail(db: Database, now: Date, id: WorldId): WorldResponse {
  const month = lastDays(now, MONTH);
  const week = lastDays(now, WEEK);
  const overWeek = shownWorlds(db, week);
  const trips = shownTrips(db, week, overWeek);
  const arrivals = trips.filter(({ to }) => to === id);
  const departures = trips.filter(({ from }) => from === id);
  return {
    id,
    days: { month, week },
    month: shownHours(db, month).get(id) ?? null,
    week:
      week !== null && overWeek.has(id)
        ? {
            tripsIn: some(arrivals),
            tripsOut: some(departures),
            arrivals: ends(arrivals, "from"),
            departures: ends(departures, "to"),
            ...weekDetail(db, week, id),
          }
        : null,
    places: places(db, id, month),
  };
}

export const worldsReads: readonly NextRead[] = [
  {
    path: WORLDS_API_PATH,
    read: ({ db, now }) => ({ status: 200, body: worlds(db, now) }),
  },
  {
    path: `${WORLDS_API_PATH}/:id`,
    read: ({ db, now, params }) => {
      const id = worldId(params["id"] ?? "");
      return id === null
        ? { status: 404, error: "Unknown world" }
        : { status: 200, body: worldDetail(db, now, id) };
    },
  },
];
