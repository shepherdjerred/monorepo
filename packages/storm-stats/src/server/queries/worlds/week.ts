/** One shown world's week: deaths, mobs slain and the game's anonymous counts. */
import type { Database } from "bun:sqlite";
import type {
  Days,
  WorldId,
  WorldWeek,
} from "@shepherdjerred/storm-stats/shared/next/worlds.ts";
import { countedPlayers } from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import { addCalendarDays } from "@shepherdjerred/storm-stats/server/time.ts";
import { onDays, tally } from "./population.ts";

const TOP = 10;

type Week = Exclude<Days, null>;

type Event = {
  readonly at: string;
  readonly kind: string;
  readonly uuid: string;
  readonly mob: string | null;
  readonly weapon: string;
};

/** A death counts against its victim, a mob slain against its killer. */
function combat(db: Database, days: Week, world: WorldId): Event[] {
  const rows = db
    .query<
      Omit<Event, "uuid"> & { uuid: string | null },
      [string, string, string]
    >(
      `SELECT occurred_at AS at, combat_kind AS kind, mob_type AS mob, weapon,
         CASE combat_kind WHEN 'pve_kill' THEN killer_uuid ELSE victim_uuid END
           AS uuid
       FROM combat_events WHERE world = ?1 AND occurred_at >= ?2
         AND occurred_at < ?3`,
    )
    // A day either side covers the offset from UTC; `onDays` has the last word.
    .all(world, days.from, addCalendarDays(days.to, 2));
  const within = onDays(days);
  return countedPlayers(
    rows.flatMap((row) =>
      row.uuid === null || !within(row.at) ? [] : [{ ...row, uuid: row.uuid }],
    ),
  );
}

/** The counter totals of one world over the days, by counter and subkey. */
function counters(db: Database, days: Week, world: WorldId) {
  const rows = db
    .query<
      { counter: string; subkey: string; count: number },
      [string, string, string]
    >(
      `SELECT counter, subkey, SUM(count) AS count FROM game_counters
       WHERE world = ?1 AND pacific_day BETWEEN ?2 AND ?3
       GROUP BY counter, subkey ORDER BY count DESC, subkey`,
    )
    .all(world, days.from, days.to);
  const of = (name: string) => rows.filter(({ counter }) => counter === name);
  const amount = (name: string, subkey: string) =>
    of(name).find((row) => row.subkey === subkey)?.count ?? 0;
  return { of, amount };
}

export function weekDetail(
  db: Database,
  days: Week,
  world: WorldId,
): Omit<WorldWeek, "tripsIn" | "tripsOut" | "arrivals" | "departures"> {
  const events = combat(db, days, world);
  const deaths = events.filter(({ kind }) => kind !== "pve_kill");
  const count = counters(db, days, world);
  const blocks = {
    placed: count.amount("blocks", "placed"),
    broken: count.amount("blocks", "broken"),
  };
  const dragons = {
    started: count.amount("dragon_fights", "started"),
    won: count.amount("dragon_fights", "won"),
  };
  const visits = count.amount("creative_visits", "entered");
  return {
    deaths: deaths.length,
    causes: tally(deaths, ({ kind, mob, weapon }) => {
      if (kind === "pvp") return "player ";
      return kind === "pve_death"
        ? `mob ${mob ?? ""}`
        : `environment ${weapon}`;
    }).map(({ key, total }) => {
      const [kind = "", id = ""] = key.split(" ");
      return { kind: causeKind(kind), id, deaths: total };
    }),
    mobs: tally(
      events.filter(({ kind, mob }) => kind === "pve_kill" && mob !== null),
      ({ mob }) => mob ?? "",
    )
      .slice(0, TOP)
      .map(({ key, total }) => ({ mob: key, kills: total })),
    teleports: count
      .of("random_teleports")
      .slice(0, TOP)
      .map(({ subkey, count: total }) => ({ biome: subkey, count: total })),
    givers: count
      .of("quest_giver_visits")
      .slice(0, TOP)
      .map(({ subkey, count: total }) => ({ id: subkey, count: total })),
    towers: count
      .of("launch_tower_flights")
      .map(({ subkey, count: total }) => ({ tower: subkey, flights: total })),
    blocks: blocks.placed + blocks.broken === 0 ? null : blocks,
    dragons: dragons.started + dragons.won === 0 ? null : dragons,
    visits: visits === 0 ? null : visits,
  };
}

function causeKind(kind: string): "mob" | "environment" | "player" {
  return kind === "mob" || kind === "player" ? kind : "environment";
}
