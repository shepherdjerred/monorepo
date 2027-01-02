import { describe, expect, test } from "vitest";
import {
  SERVER_EXPLORE_API_PATH,
  ServerExploreResponseSchema,
} from "@shepherdjerred/storm-stats/shared/next/server-explore.ts";
import {
  openSeededTestApps,
  requestJson,
} from "@shepherdjerred/storm-stats/server/test-harness.ts";
import {
  addCalendarDays,
  toPacificDay,
} from "@shepherdjerred/storm-stats/server/time.ts";

const NOW = new Date("2026-12-31T20:00:00Z");
const PRIVATE_KEYS =
  /"(?:address|addresses|sources|bounces|joinAddress|countryCode|country|clientBrand|ip)"/;

function open() {
  const apps = openSeededTestApps(NOW);
  apps.setRedesignEnabled(true);
  return apps;
}

async function read(search: string) {
  const { publicApp } = open();
  const response = await publicApp.request(
    `${SERVER_EXPLORE_API_PATH}${search}`,
  );
  expect(response.status).toBe(200);
  const text = await response.text();
  expect(text).not.toMatch(PRIVATE_KEYS);
  expect(text).not.toContain("ts-mc.net");
  return ServerExploreResponseSchema.parse(JSON.parse(text));
}

describe("server page explore", () => {
  test("presets end yesterday, today included in none of them", async () => {
    const yesterday = addCalendarDays(toPacificDay(NOW), -1);
    for (const [search, days] of [
      ["", 7],
      ["?range=7d", 7],
      ["?range=30d", 30],
    ] as const) {
      const body = await read(search);
      expect(body.current.to).toBe(yesterday);
      expect(body.current.from).toBe(addCalendarDays(yesterday, 1 - days));
    }
  });

  test("nothing before the records is counted, compared or charted", async () => {
    const body = await read("?range=90d");
    expect(body.current.from).toBe(body.recordsSince);
    expect(body.previous).toBeNull();
    expect(body.previousRates).toBeNull();
    for (const pair of body.days) {
      expect(pair.current.from >= body.recordsSince).toBe(true);
      expect(pair.previous).toBeNull();
    }
  });

  test("joins are totals, and only the community section reads them", async () => {
    const community = await read("?section=community");
    expect(community.players).toEqual({ total: 0, rows: [] });
    expect(community.community).not.toBeNull();
    expect(Object.keys(community.joins ?? {}).sort()).toEqual([
      "firstJoins",
      "sessions",
    ]);
    const activity = await read("");
    expect(activity.joins).toBeNull();
  });

  test.each([
    "?from=2026-12-01",
    "?range=7d&range=30d",
    "?from=2026-12-30&to=2027-01-05",
    "?section=community&platform=java",
    "?section=retention&cohort=2026-12-29",
    "?nonsense=1",
  ])("refuses %s", async (search) => {
    const { publicApp } = open();
    const response = await publicApp.request(
      `${SERVER_EXPLORE_API_PATH}${search}`,
    );
    expect(response.status).toBe(400);
  });

  test("a filter that leaves one player doesn't narrow where they played", async () => {
    const { store, publicApp } = open();
    store.read((db) => {
      db.run("UPDATE players SET platform = 'java'");
      db.run(
        `UPDATE players SET platform = 'bedrock' WHERE uuid = (
           SELECT player_uuid FROM session_intervals
           WHERE pacific_day = ? AND active_ms > 0 LIMIT 1)`,
        [addCalendarDays(toPacificDay(NOW), -1)],
      );
    });
    const body = async (search: string) =>
      ServerExploreResponseSchema.parse(
        await requestJson(publicApp, `${SERVER_EXPLORE_API_PATH}${search}`),
      );
    const everyone = await body("");
    const one = await body(
      `?platform=bedrock&day=${addCalendarDays(toPacificDay(NOW), -1)}`,
    );
    expect(one.current.players).toBe(1);
    expect(everyone.current.players).toBeGreaterThan(1);
    expect(one.playtime).toEqual(everyone.playtime);
    store.close();
  });

  test.each([
    [4, false],
    [5, true],
  ])("with %i people playing, places are sent: %s", async (people, sent) => {
    const { store, publicApp, setRedesignEnabled } = openSeededTestApps(NOW);
    setRedesignEnabled(true);
    const day = addCalendarDays(toPacificDay(NOW), -1);
    store.read((db) => {
      // Only the first `people` players of the day keep their active time.
      db.run(
        `UPDATE session_intervals SET active_ms = 0
           WHERE pacific_day = ?1 AND player_uuid NOT IN (
             SELECT DISTINCT player_uuid FROM session_intervals
             WHERE pacific_day = ?1 AND active_ms > 0
             ORDER BY player_uuid LIMIT ?2)`,
        [day, people],
      );
      db.run(
        "UPDATE session_intervals SET world = 'world', mode = 'survival' WHERE pacific_day = ?",
        [day],
      );
      // One of the day's players used a feature that says where they went.
      db.run(
        `INSERT OR REPLACE INTO stats_collection_coverage (stream, tracked_since, updated_at)
         VALUES ('features', '2026-11-25T08:00:00.000Z', ?)`,
        [NOW.toISOString()],
      );
      db.run(
        `INSERT INTO feature_events (event_id, player_uuid, feature, action, occurred_at)
         SELECT 'quiet-day', player_uuid, 'arena', 'joined', ? FROM session_intervals
         WHERE pacific_day = ? AND active_ms > 0 LIMIT 1`,
        [`${day}T20:00:00.000Z`, day],
      );
    });
    const { playtime, features } = ServerExploreResponseSchema.parse(
      await requestJson(
        publicApp,
        `${SERVER_EXPLORE_API_PATH}?section=community&from=${day}&to=${day}`,
      ),
    );
    expect(features.actions.some((action) => action.users > 0)).toBe(sent);
    expect(playtime.worlds.length > 0).toBe(sent);
    expect(playtime.modes.length > 0).toBe(sent);
    store.close();
  });

  test.each(["platform=java", "group=regular", "milestone=ten&outcome=yes"])(
    "%s doesn't change which features are sent",
    async (filter) => {
      const { publicApp } = open();
      const refused = await publicApp.request(
        `${SERVER_EXPLORE_API_PATH}?section=community&${filter}`,
      );
      expect(refused.status).toBe(400);
      const [plain, narrowed] = [await read(""), await read(`?${filter}`)];
      expect(plain.features.actions).toEqual([]);
      expect(narrowed.features).toEqual(plain.features);
    },
    20_000,
  );

  test.each([
    [4, false],
    [5, true],
  ])("a world with %i people in it is shown: %s", async (people, shown) => {
    const { store, publicApp, setRedesignEnabled } = openSeededTestApps(NOW);
    setRedesignEnabled(true);
    const day = addCalendarDays(toPacificDay(NOW), -1);
    store.read((db) => {
      db.run(
        "UPDATE session_intervals SET world = 'world', mode = 'survival' WHERE pacific_day = ?",
        [day],
      );
      db.run(
        `UPDATE session_intervals SET world = 'creative', mode = 'creative'
         WHERE pacific_day = ?1 AND player_uuid IN (
           SELECT DISTINCT player_uuid FROM session_intervals
           WHERE pacific_day = ?1 AND active_ms > 0
           ORDER BY player_uuid LIMIT ?2)`,
        [day, people],
      );
    });
    const { playtime } = ServerExploreResponseSchema.parse(
      await requestJson(
        publicApp,
        `${SERVER_EXPLORE_API_PATH}?from=${day}&to=${day}`,
      ),
    );
    const worlds = playtime.worlds.map((row) => row.world);
    // All hours are on the page too, so a second world goes with a lone one.
    expect(worlds.toSorted()).toEqual(shown ? ["creative", "world"] : []);
    expect(playtime.modes.length > 0).toBe(shown);
    store.close();
  });

  test("the list's total leaves out people the headline counts", async () => {
    const { store, publicApp } = open();
    // Two spellings of the same dates, so the second isn't the cached answer.
    const body = async (search: string) =>
      ServerExploreResponseSchema.parse(
        await requestJson(publicApp, `${SERVER_EXPLORE_API_PATH}${search}`),
      );
    const before = await body("");
    const named = before.players.rows[0];
    if (named === undefined) throw new Error("The demo data lists nobody");
    store.read((db) => {
      db.run("UPDATE players SET name = uuid WHERE uuid = ?", [named.uuid]);
    });
    const after = await body("?range=7d");
    expect(after.current.players).toBe(before.current.players);
    expect(after.players.total).toBe(before.players.total - 1);
    store.close();
  });

  test("the public listener has it only with the redesign on", async () => {
    const { publicApp, staffApp } = openSeededTestApps(NOW);
    const hidden = await publicApp.request(SERVER_EXPLORE_API_PATH);
    const shown = await staffApp.request(SERVER_EXPLORE_API_PATH);
    expect([hidden.status, shown.status]).toEqual([404, 200]);
  });
});
