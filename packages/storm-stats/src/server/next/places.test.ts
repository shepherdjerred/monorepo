/**
 * Where named people go, and where they died, are only ever totals. Every read
 * of the redesigned site is called as the public against made-up players, and
 * fails if what names a player also carries a place.
 */
import { afterAll, expect, test } from "vitest";
import { pacificCalendarDay } from "@shepherdjerred/storm-theme/seasonal-calendar";
import { seedDemoData } from "@shepherdjerred/storm-stats/seed-demo.ts";
import { StormStatsStore } from "@shepherdjerred/storm-stats/server/store.ts";
import {
  STORM_SKILLS,
  WORLD_BUCKETS,
  WORLD_LABELS,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import { GAMES_API } from "@shepherdjerred/storm-stats/shared/next/games.ts";
import {
  BOARD_IDS,
  LEADERBOARDS_API,
} from "@shepherdjerred/storm-stats/shared/next/leaderboards.ts";
import {
  WORLD_IDS,
  WORLDS_API_PATH,
} from "@shepherdjerred/storm-stats/shared/next/worlds.ts";
import { ITEM_RECIPES_API_PATH } from "@shepherdjerred/storm-stats/shared/next/items-recipes.ts";
import { EVENTS_API_PATH } from "@shepherdjerred/storm-stats/shared/next/events.ts";
import { currentOrNextOccurrence } from "@shepherdjerred/storm-stats/shared/next/events-dates.ts";
import { EVENT_CONTENT } from "./events/content.ts";
import { NEXT_READS } from "./reads.ts";

const NOW = new Date("2026-12-20T20:00:00.000Z");
const store = StormStatsStore.open(":memory:");
seedDemoData(store, NOW);
// The demo has nobody sharing who they play with: turn it on for everyone and
// have two of them fight, so that read has something to check.
store.read((db) => {
  db.run("INSERT INTO shared_play_optins SELECT uuid FROM players");
  db.run(`INSERT INTO rwf_kills (match_id, sequence, occurred_at, killer_kind,
      killer_uuid, victim_uuid, cause)
    SELECT a.uuid || b.uuid, 0, '2026-12-18T20:00:00.000Z', 'player',
      a.uuid, b.uuid, 'sword'
    FROM players AS a JOIN players AS b ON a.uuid <> b.uuid`);
});
afterAll(() => {
  store.close();
});

/** A world named as a value says as much as a key does. */
const WORLD_NAMES: ReadonlySet<unknown> = new Set([
  ...WORLD_BUCKETS,
  ...Object.values(WORLD_LABELS),
]);

/** A key with one of these words in it says where someone was. */
const PLACE_WORDS: ReadonlySet<string> = new Set(
  "world worlds mode modes location locations coordinate coordinates coords x y z dimension biome position".split(
    " ",
  ),
);

/** Places that may stay, by read and key, each with why. */
const EXCEPTIONS: ReadonlyMap<string, string> = new Map([
  ...["biome", "plotX", "plotZ", "worldX", "worldZ"].map(
    (key) =>
      [
        `/api/v1/player-page/:id/trade economy.creativePlots[].${key}`,
        "A claimed plot is something they built, which the LiveMap already marks for everyone. It doesn't say where they are or have been.",
      ] as const,
  ),
  [
    "/api/v1/player-page/:id/games minigames.recentArenaRuns[].mode",
    "Which kind of arena run it was, not where the player is.",
  ],
]);

function column(sql: string): string[] {
  return store.read((db) =>
    db
      .query<{ value: string }, []>(sql)
      .all()
      .map(({ value }) => value),
  );
}

const players = column("SELECT uuid AS value FROM players");

/** What to put in each address. A new parameter has to be added here. */
function addresses(path: string): readonly Record<string, string>[] {
  if (!path.includes(":")) return [{}];
  if (path.startsWith("/api/v1/player-page/") || path === GAMES_API.player)
    return players.map((id) => ({ id }));
  if (path === "/api/v1/perks/skills/:skill")
    return STORM_SKILLS.map((skill) => ({ skill }));
  if (path === GAMES_API.match)
    return column("SELECT match_id AS value FROM rwf_matches").map((id) => ({
      id,
    }));
  if (path === GAMES_API.survival)
    return [{ id: "settlement" }, { id: "rustworks" }];
  if (path === `${ITEM_RECIPES_API_PATH}/:id`)
    return column("SELECT DISTINCT item AS value FROM item_recipes").map(
      (id) => ({ id }),
    );
  if (path === LEADERBOARDS_API) return BOARD_IDS.map((board) => ({ board }));
  if (path === "/api/v1/towns/:name")
    return column(
      "SELECT DISTINCT town_name AS value FROM player_gameplay WHERE town_name IS NOT NULL",
    ).map((name) => ({ name }));
  if (path === `${WORLDS_API_PATH}/:id`) return WORLD_IDS.map((id) => ({ id }));
  if (path === `${EVENTS_API_PATH}/:id`)
    return EVENT_CONTENT.map(({ slug }) => ({ id: slug }));
  if (path === `${EVENTS_API_PATH}/:id/:year`)
    return EVENT_CONTENT.map((event) => ({
      id: event.slug,
      year: String(
        currentOrNextOccurrence(event, pacificCalendarDay(NOW)).year,
      ),
    }));
  throw new Error(`No sample address for ${path}`);
}

/** Whether the whole answer is about one player. */
const aboutOnePlayer = (path: string) =>
  path.startsWith("/api/v1/player-page/") || path === GAMES_API.player;

function namesPlayer(entry: object): boolean {
  const keys = Object.entries(entry)
    .filter(([, value]) => typeof value === "string")
    .map(([key]) => key);
  return (
    keys.some((key) => /^uuid$|Uuid$|^playerName$/u.test(key)) ||
    (keys.includes("name") && "skinHash" in entry)
  );
}

const isPlace = (key: string) =>
  key
    .replaceAll(/([a-z])([A-Z])/gu, "$1 $2")
    .toLowerCase()
    .split(/[ _]/u)
    .some((word) => PLACE_WORDS.has(word));

/** What puts a place beside a player, as `list[].key`. */
function places(value: unknown, named: boolean, at: string): string[] {
  if (Array.isArray(value))
    return value.flatMap((item) => places(item, named, `${at}[]`));
  if (typeof value !== "object" || value === null)
    return named && WORLD_NAMES.has(value) ? [at] : [];
  const about = named || namesPlayer(value);
  return Object.entries(value).flatMap(([key, child]) => {
    const here = at === "" ? key : `${at}.${key}`;
    return about && isPlace(key) ? [here] : places(child, about, here);
  });
}

test("no read says where a named player was", () => {
  const found = new Set<string>();
  for (const { path, read } of NEXT_READS) {
    let answered = 0;
    for (const params of addresses(path)) {
      const result = store.read((db) =>
        read({
          db,
          now: NOW,
          params,
          query: new URLSearchParams(),
          viewer: "public",
        }),
      );
      if (result.status !== 200) continue;
      answered += 1;
      const body: unknown = structuredClone(result.body);
      for (const key of places(body, aboutOnePlayer(path), ""))
        found.add(`${path} ${key}`);
    }
    expect(answered, `${path} answered for nobody`).toBeGreaterThan(0);
  }
  expect([...found].filter((key) => !EXCEPTIONS.has(key)).toSorted()).toEqual(
    [],
  );
  expect([...EXCEPTIONS.keys()].filter((key) => !found.has(key))).toEqual([]);
});

test("the guard sees a place beside a player", () => {
  const uuid = "5e5e5e5e-0000-4000-8000-000000000001";
  expect(places({ rows: [{ uuid, at: { worldX: 1 } }] }, false, "")).toEqual([
    "rows[].at.worldX",
  ]);
  expect(places({ uuid, seen: ["The End"], in: "map2" }, false, "")).toEqual([
    "seen[]",
    "in",
  ]);
  expect(places({ totals: [{ world: "frontier" }] }, false, "")).toEqual([]);
});
