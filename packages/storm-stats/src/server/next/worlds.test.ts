import { afterEach, beforeEach, expect, test } from "vitest";
import {
  WorldResponseSchema,
  WorldsResponseSchema,
} from "@shepherdjerred/storm-stats/shared/next/worlds.ts";
import { StormStatsStore } from "@shepherdjerred/storm-stats/server/store.ts";
import { worldsReads } from "./worlds.ts";

const NOW = new Date("2026-12-09T20:00:00Z");
const DAY = "2026-12-07";
const AT = "2026-12-07T20:00:00.000Z";

let store: StormStatsStore;
let events = 0;
beforeEach(() => {
  store = StormStatsStore.open(":memory:");
});
afterEach(() => {
  store.close();
});

const uuid = (id: number) =>
  `57040000-0000-4000-8000-${String(id).padStart(12, "0")}`;
const eventId = () => `event-${String((events += 1))}`;

function run(sql: string, ...values: (string | number | null)[]) {
  store.read((db) => db.query(sql).run(...values));
}

function player(id: number, name = `Sample${String(id)}`) {
  run(
    `INSERT OR IGNORE INTO players (uuid, name, name_lower, first_seen_at,
       last_seen_at) VALUES (?, ?, ?, ?, ?)`,
    uuid(id),
    name,
    name.toLowerCase(),
    AT,
    AT,
  );
}

/** A session since records began, which is what lists a player by name. */
function playedRecently(id: number) {
  run(
    "INSERT INTO sessions (session_id, player_uuid, player_name, started_at) VALUES (?, ?, ?, ?)",
    eventId(),
    uuid(id),
    `Sample${String(id)}`,
    "2026-12-01T20:00:00.000Z",
  );
}

/** An hour of play in a world for each of the players. */
function play(world: string, ids: readonly number[], day = DAY) {
  for (const id of ids) {
    player(id);
    const session = eventId();
    run(
      "INSERT INTO sessions (session_id, player_uuid, player_name, started_at) VALUES (?, ?, ?, ?)",
      session,
      uuid(id),
      `Sample${String(id)}`,
      AT,
    );
    run(
      `INSERT INTO session_intervals (event_id, session_id, player_uuid, started_at,
         ended_at, pacific_day, pacific_dow, pacific_hour, world, mode,
         connected_ms, active_ms)
       VALUES (?, ?, ?, ?, ?, ?, 0, 12, ?, 'survival', 7200000, 3600000)`,
      eventId(),
      session,
      uuid(id),
      AT,
      AT,
      day,
      world,
    );
  }
}

function trip(
  id: number,
  [from, to]: readonly [string, string],
  route: string | null,
  day = DAY,
) {
  run(
    `INSERT INTO world_changes (event_id, occurred_at, pacific_day, player_uuid,
       player_name, from_world, to_world, cause, route, unexpected)
     VALUES (?, ?, ?, ?, 'Sample', ?, ?, 'command', ?, 0)`,
    eventId(),
    AT,
    day,
    uuid(id),
    from,
    to,
    route,
  );
}

function death(id: number, world: string, mob: string) {
  run(
    `INSERT INTO combat_events (event_id, occurred_at, combat_kind, victim_uuid,
       mob_type, weapon, world) VALUES (?, ?, 'pve_death', ?, ?, 'MOB', ?)`,
    eventId(),
    AT,
    uuid(id),
    mob,
    world,
  );
}

function counter(name: string, subkey: string, world: string, count: number) {
  run(
    "INSERT INTO game_counters VALUES (?, ?, ?, ?, ?, ?)",
    name,
    subkey,
    world,
    AT,
    DAY,
    count,
  );
}

function read(path: string, params: Record<string, string> = {}) {
  const found = worldsReads.find((entry) => entry.path === path);
  if (found === undefined) throw new Error(`No read at ${path}`);
  return store.read((db) =>
    found.read({
      db,
      now: NOW,
      params,
      query: new URLSearchParams(),
      viewer: "public",
    }),
  );
}

function answer(path: string, params?: Record<string, string>): unknown {
  const result = read(path, params);
  if (result.status !== 200) throw new Error(result.error);
  return result.body;
}

const summary = () => WorldsResponseSchema.parse(answer("/api/v1/worlds"));
const world = (id: string) =>
  WorldResponseSchema.parse(answer("/api/v1/worlds/:id", { id }));

const FIVE = [1, 2, 3, 4, 5];
const FOUR = [1, 2, 3, 4];

test("a world with four players has no figures, and one with five does", () => {
  play("frontier", FIVE);
  // Its hours go with Creative's, or Server's total would give Creative's.
  play("world", FIVE);
  play("creative", FOUR);
  death(1, "creative", "ZOMBIE");
  death(1, "frontier", "ZOMBIE");
  counter("creative_visits", "entered", "creative", 9);

  const figures = new Map(summary().worlds.map((row) => [row.id, row]));
  expect(figures.get("frontier")).toEqual({
    id: "frontier",
    activeMs: 5 * 3_600_000,
    tripsIn: null,
    deaths: 1,
  });
  expect(figures.get("creative")).toEqual({
    id: "creative",
    activeMs: null,
    tripsIn: null,
    deaths: null,
  });
  expect(world("creative")).toMatchObject({ month: null, week: null });
  expect(world("frontier").month).toEqual({
    activeMs: 5 * 3_600_000,
    players: 5,
  });

  play("creative", [5]);
  expect(world("creative").week).toMatchObject({ deaths: 1, visits: 9 });
});

test("no trip figure includes a world or a route left out", () => {
  play("frontier", FIVE);
  play("world", FIVE);
  play("creative", FOUR);
  for (const id of FIVE) trip(id, ["frontier", "world"], "spawn");
  // Four people, however often, are too few for a route.
  for (const id of [...FOUR, 1]) trip(id, ["world", "frontier"], "home");
  // And five are too few when one of the worlds is left out.
  for (const id of FIVE) trip(id, ["world", "creative"], "warp");

  expect(summary().travel).toEqual({
    trips: 5,
    travellers: 5,
    stargate: 0,
    routes: [{ from: "frontier", to: "world", trips: 5 }],
    ways: [{ way: "spawn", trips: 5 }],
    daily: [
      { day: "2026-12-07", trips: 5 },
      { day: "2026-12-08", trips: 0 },
    ],
  });
  expect(world("world").week).toMatchObject({
    tripsIn: 5,
    tripsOut: null,
    arrivals: [{ world: "frontier", trips: 5 }],
    departures: [],
  });
  expect(world("frontier").week).toMatchObject({
    tripsIn: null,
    tripsOut: 5,
    arrivals: [],
  });
  const rows = summary().worlds;
  expect(rows.find(({ id }) => id === "frontier")?.tripsIn).toBeNull();
});

test("the daily chart starts at the first trip it counts", () => {
  play("frontier", FIVE);
  play("world", FIVE);
  // One person's route is left out, so its day must not appear.
  trip(1, ["world", "frontier"], "home", "2026-12-03");
  for (const id of FIVE) trip(id, ["frontier", "world"], "spawn");
  expect(summary().travel?.daily).toEqual([
    { day: "2026-12-07", trips: 5 },
    { day: "2026-12-08", trips: 0 },
  ]);
});

test("hours are hidden by the rule Server's hours by world follows", () => {
  play("frontier", [1, 2, 3, 4, 5, 6]);
  play("world", FIVE);
  play("creative", FOUR);
  // Creative's hours could be had from Server's total, so Hearthland's go too.
  const hoursOf = new Map(
    summary().worlds.map((row) => [row.id, row.activeMs]),
  );
  expect(hoursOf.get("frontier")).toBe(6 * 3_600_000);
  expect(hoursOf.get("world")).toBeNull();
  expect(hoursOf.get("creative")).toBeNull();
  expect(world("world").month).toBeNull();
  // Its week is about it alone, so it stays.
  expect(world("world").week).not.toBeNull();
});

test("counts appear once the game has sent them, and only where they happened", () => {
  play("frontier", FIVE);
  play("world_the_end", FIVE);
  expect(world("frontier").week).toMatchObject({
    teleports: [],
    givers: [],
    towers: [],
    blocks: null,
    dragons: null,
    visits: null,
  });

  counter("random_teleports", "plains", "frontier", 3);
  counter("blocks", "placed", "frontier", 7);
  counter("dragon_fights", "started", "world_the_end", 2);
  expect(world("frontier").week).toMatchObject({
    teleports: [{ biome: "plains", count: 3 }],
    blocks: { placed: 7, broken: 0 },
    dragons: null,
  });
  expect(world("world_the_end").week?.dragons).toEqual({ started: 2, won: 0 });
});

test("places are shown however few players there are, with no camp names", () => {
  for (const [name, kind, x] of [
    ["Example Town", "town", 500],
    ["Sample's camp", "camp", 3000],
  ] as const) {
    run(
      `INSERT INTO towns_directory (name, members, claims, kind, created_at,
         home_world, home_x, home_z) VALUES (?, 1, 4, ?, ?, 'frontier', ?, 0)`,
      name,
      kind,
      AT,
      x,
    );
  }
  const answered = world("frontier");
  expect(answered.places).toMatchObject({
    towns: [{ name: "Example Town", claims: 4 }],
    camps: 1,
    newCamps: [{ day: "2026-12-07", camps: 1 }],
  });
  expect(answered.places.distances.map(({ places }) => places)).toEqual([
    1, 0, 1, 0,
  ]);
  expect(JSON.stringify(answered)).not.toContain("Sample's camp");
});

test("plots name only builders who still play, and none beyond the border", () => {
  player(1);
  player(2, "Player-57040000");
  for (const [column, owner, name, x] of [
    [0, 1, "Glass House", 46],
    [1, 1, null, 138],
    [2, 2, null, 230],
    [3, 1, "Far Away", 1460],
  ] as const) {
    run(
      `INSERT INTO creative_plots (plot_x, plot_z, owner_uuid, owner_name, name,
         world_x, world_z) VALUES (?, 0, ?, 'Player-57040000', ?, ?, 46)`,
      column,
      uuid(owner),
      name,
      x,
    );
  }
  // No session since records began: counted, not named.
  expect(world("creative").places.plots).toEqual({ total: 3, builders: [] });
  playedRecently(1);
  expect(world("creative").places.plots).toEqual({
    total: 3,
    builders: [{ name: "Sample1", plots: 2 }],
  });
  expect(world("creative").places.plotsCapped).toBe(false);
  expect(world("frontier").places.plots.total).toBe(0);
  for (let column = 4; column < 200; column += 1) {
    run(
      `INSERT INTO creative_plots (plot_x, plot_z, owner_uuid, owner_name,
         world_x, world_z) VALUES (?, 1, ?, 'Sample1', 46, 138)`,
      column,
      uuid(1),
    );
  }
  expect(world("creative").places.plotsCapped).toBe(true);
});

test("a game's own world has no page", () => {
  expect(read("/api/v1/worlds/:id", { id: "arena" }).status).toBe(404);
});
