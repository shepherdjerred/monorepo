import type { Database } from "bun:sqlite";
import { countedPlayers } from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import { sinceStatsStart } from "@shepherdjerred/storm-stats/server/next/rules/since-2026.ts";
import {
  addCalendarDays,
  toPacificDay,
} from "@shepherdjerred/storm-stats/server/time.ts";
import {
  PerkStargatesResponseSchema,
  type PerkStargatesResponse,
} from "@shepherdjerred/storm-stats/shared/next/perks/tracks-api.ts";
import { loadPerkPeople, type PerkPerson } from "./people.ts";

const TRIP_DAYS = 7;

function loadTrips(db: Database, now: Date): PerkStargatesResponse["trips"] {
  const today = toPacificDay(now);
  const rows = db
    .query<{ uuid: string; from: string; to: string }, [string, string]>(
      `SELECT player_uuid AS uuid, from_world AS "from", to_world AS "to"
       FROM world_changes WHERE route = 'stargate'
       AND ${sinceStatsStart("pacific_day")} AND pacific_day >= ? AND pacific_day < ?`,
    )
    .all(addCalendarDays(today, -TRIP_DAYS), today);
  const counts = new Map<string, { from: string; to: string; trips: number }>();
  for (const { from, to } of countedPlayers(rows)) {
    const key = `${from} ${to}`;
    const route = counts.get(key) ?? { from, to, trips: 0 };
    counts.set(key, { ...route, trips: route.trips + 1 });
  }
  return PerkStargatesResponseSchema.shape.trips.parse(
    [...counts.values()].toSorted(
      (a, b) =>
        b.trips - a.trips ||
        a.from.localeCompare(b.from) ||
        a.to.localeCompare(b.to),
    ),
  );
}

/**
 * How many gates each listed player owns. Every stored gate has an owner, so
 * these add up to every gate a current player holds.
 */
function loadOwners(
  db: Database,
  people: readonly PerkPerson[],
): PerkStargatesResponse["builders"] {
  const gates = new Map(
    db
      .query<{ uuid: string; gates: number }, []>(
        "SELECT player_uuid AS uuid, stargate_count AS gates FROM player_world_extras",
      )
      .all()
      .map((row) => [row.uuid, row.gates]),
  );
  return people
    .flatMap(({ player, tracks }) => {
      const level = tracks["mechanic"] ?? 0;
      const owned = gates.get(player.uuid) ?? 0;
      return level > 0 || owned > 0 ? [{ player, level, gates: owned }] : [];
    })
    .toSorted((a, b) => b.gates - a.gates || b.level - a.level);
}

export function loadPerkStargates(
  db: Database,
  now: Date,
): PerkStargatesResponse {
  const builders = loadOwners(db, loadPerkPeople(db));
  return PerkStargatesResponseSchema.parse({
    total: builders.reduce((sum, { gates }) => sum + gates, 0),
    trips: loadTrips(db, now),
    builders,
  });
}
