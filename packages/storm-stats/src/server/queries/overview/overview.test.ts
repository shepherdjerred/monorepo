import { expect, test } from "vitest";
import {
  arenaHref,
  OVERVIEW_EVENT_API_PATH,
  OVERVIEW_FIRSTS_API_PATH,
  OVERVIEW_LATELY_API_PATH,
  OVERVIEW_LEADERS_API_PATH,
  OVERVIEW_NOW_API_PATH,
  OVERVIEW_SPOTLIGHT_API_PATH,
  OVERVIEW_WEEK_API_PATH,
  OverviewEventResponseSchema,
  OverviewFirstsResponseSchema,
  OverviewLatelyResponseSchema,
  OverviewLeadersResponseSchema,
  OverviewNowResponseSchema,
  OverviewSpotlightResponseSchema,
  OverviewWeekResponseSchema,
} from "@shepherdjerred/storm-stats/shared/next/overview.ts";
import {
  NOW,
  addArenaRun,
  addForge,
  addPlayer,
  addTown,
  answer,
  uuid,
} from "./test-world.ts";

const names = (rows: readonly { readonly name: string }[]) =>
  rows.map(({ name }) => name);

test("an arena links to its own section of the Games page", () => {
  expect(
    ["colosseum", "settlement", "rustworks", "new"].map((arena) =>
      arenaHref(arena),
    ),
  ).toEqual([
    "/games#colosseum",
    "/games#settlement",
    "/games#rustworks",
    "/games",
  ]);
});

test("rankings leave out the unnamed and people who haven't played", async () => {
  const body = OverviewLeadersResponseSchema.parse(
    await answer(OVERVIEW_LEADERS_API_PATH, (db) => {
      addPlayer(db, 1, "Unknown player", { hours: 50, mobs: 50 });
      addPlayer(db, 2, "Gone", { playedAt: null, mobs: 40 });
      addPlayer(db, 3, "Alice", { hours: 3, mobs: 7 });
      // Longer on than Alice, but mostly away.
      addPlayer(db, 4, "Bob", { hours: 2, awayHours: 30 });
    }),
  );
  expect(body.playtime.map(({ name, value }) => [name, value])).toEqual([
    ["Alice", 3],
    ["Bob", 2],
  ]);
  expect(names(body.mobs)).toEqual(["Alice"]);
  expect(body.advancements).toEqual([]);
});

test("the week is seven full days, so today is left out", async () => {
  const body = OverviewWeekResponseSchema.parse(
    await answer(OVERVIEW_WEEK_API_PATH, (db) => {
      const id = addPlayer(db, 1, "Alice");
      for (const [event, day] of [
        ["a", "2026-12-23"],
        ["b", "2026-12-24"],
        ["c", "2026-12-31"],
      ])
        db.run(
          `INSERT INTO session_intervals (event_id, session_id, player_uuid,
             started_at, ended_at, pacific_day, pacific_dow, pacific_hour,
             world, mode, connected_ms, active_ms)
           VALUES (?, ?, ?, ?, ?, ?, 0, 0, 'frontier', 'survival', 10800000, 7200000)`,
          [event ?? "", `session-${id}`, id, day ?? "", day ?? "", day ?? ""],
        );
    }),
  );
  expect(body).toEqual({ players: 1, newPlayers: 0, hours: 2 });
});

test("online is unknown without a fresh report, and hides the unnamed", async () => {
  const stale = OverviewNowResponseSchema.parse(
    await answer(OVERVIEW_NOW_API_PATH, () => {
      /* nothing reported */
    }),
  );
  expect(stale.online).toBeNull();

  const player = {
    mode: "survival",
    world: "frontier",
    afk: false,
    pingMs: 40,
    sessionStartedAt: "2026-12-31T19:00:00.000Z",
  };
  const fresh = OverviewNowResponseSchema.parse(
    await answer(OVERVIEW_NOW_API_PATH, (db) => {
      db.run(
        "UPDATE server_state SET online_players_json = ?, snapshot_captured_at = ?",
        [
          JSON.stringify([
            { uuid: uuid(1), name: "Alice", ...player },
            { uuid: uuid(2), name: "Unknown player", ...player },
          ]),
          NOW.toISOString(),
        ],
      );
    }),
  );
  expect(fresh.online?.map(({ name, minutes }) => [name, minutes])).toEqual([
    ["Alice", 60],
  ]);
  // Where someone is stays out of anything that names them.
  expect(Object.keys(fresh.online?.[0] ?? {}).toSorted()).toEqual([
    "away",
    "minutes",
    "name",
    "pingMs",
    "skinHash",
    "uuid",
  ]);
});

/** A December event with one hunt, led by someone who has left. */
const event = (id: string, lastDay: string) => ({
  id,
  title: id,
  theme: "snow",
  currency: "flakes",
  firstDay: "2026-12-01",
  lastDay,
  inGracePeriod: false,
  activities: [
    {
      id: "hunt",
      name: "Hunt",
      kind: "hunt",
      total: 3,
      target: 15,
      participants: 2,
      leaders: [
        { uuid: uuid(2), name: "Gone", value: 9 },
        { uuid: uuid(1), name: "Alice", value: 3 },
      ],
    },
  ],
});

test("an event that has ended is not shown, and leaders follow the rules", async () => {
  const body = OverviewEventResponseSchema.parse(
    await answer(OVERVIEW_EVENT_API_PATH, (db) => {
      addPlayer(db, 1, "Alice");
      addPlayer(db, 2, "Gone", { playedAt: null });
      db.run(
        `INSERT INTO seasonal_state (id, captured_at, time_zone,
           active_events_json, upcoming_events_json) VALUES (1, ?, 'x', ?, ?)`,
        [
          NOW.toISOString(),
          JSON.stringify([
            event("over", "2026-12-30"),
            { ...event("grace", "2026-12-30"), inGracePeriod: true },
            event("on", "2027-01-01"),
          ]),
          JSON.stringify([
            {
              id: "next",
              title: "Next",
              firstDay: "2027-01-15",
              lastDay: "2027-01-21",
            },
          ]),
        ],
      );
    }),
  );
  expect(body.events.map(({ id }) => id)).toEqual(["on"]);
  expect(names(body.events[0]?.activities[0]?.leaders ?? [])).toEqual([
    "Alice",
  ]);
  expect(body.next?.title).toBe("Next");
});

test("the spotlight lists only towns with land and counts real flows", async () => {
  const body = OverviewSpotlightResponseSchema.parse(
    await answer(OVERVIEW_SPOTLIGHT_API_PATH, (db) => {
      const id = addPlayer(db, 1, "Alice");
      db.run("DELETE FROM player_gameplay");
      db.run(
        `INSERT INTO player_gameplay (player_uuid, player_name, captured_at, tracks_json)
         VALUES (?, 'Alice', ?, '{"mechanic":3,"governor":0}')`,
        [id, NOW.toISOString()],
      );
      addTown(db, { name: "Farside", claims: 86, owner: "Alice" });
      addTown(db, { name: "Oldtown", claims: 0, owner: "Alice" });
      addTown(db, {
        name: "Ruins",
        claims: 5,
        owner: "Alice",
        kind: "heritage",
      });
      for (const [day, reason, inflows, outflows] of [
        ["2026-12-30", "quest:a", 30, 0],
        ["2026-12-30", "seasonal winter", 10, 0],
        ["2026-12-29", "teleport:home", 0, 25],
        ["2026-12-31", "quest:a", 999, 0],
      ] as const)
        db.run("INSERT INTO economy_daily_flows VALUES (?, ?, ?, ?, ?)", [
          day,
          reason,
          inflows,
          outflows,
          inflows - outflows,
        ]);
    }),
  );
  expect(body.perks).toEqual([{ track: "mechanic", players: 1, topLevel: 3 }]);
  expect(body.towns.map(({ name, owner }) => [name, owner?.name])).toEqual([
    ["Farside", "Alice"],
  ]);
  expect(body.economy).toEqual({
    earned: 40,
    spent: 25,
    fromEvents: 10,
    fromQuests: 30,
  });
});

test("a first belongs to whoever was first, or to nobody", async () => {
  const body = OverviewFirstsResponseSchema.parse(
    await answer(OVERVIEW_FIRSTS_API_PATH, (db) => {
      const gone = addPlayer(db, 1, "Gone", { playedAt: null });
      const alice = addPlayer(db, 2, "Alice");
      const bob = addPlayer(db, 3, "Bob");
      addForge(db, gone, 3, "2026-12-01T20:00:00.000Z");
      addForge(db, alice, 4, "2026-12-26T20:00:00.000Z");
      addForge(db, bob, 4, "2026-12-27T20:00:00.000Z");
      // Another arena and an earlier survival run are never a "clear".
      addArenaRun(db, {
        id: "s",
        at: "2026-12-05T20:00:00.000Z",
        waves: 12,
        mode: "survival",
        arena: "settlement",
        victory: true,
        team: [alice],
      });
      addArenaRun(db, {
        id: "r",
        at: "2026-12-28T20:00:00.000Z",
        waves: 72,
        victory: true,
        team: [alice, bob],
      });
    }),
  );
  expect(
    body.firsts.map((first) => [first.kind, first.player.name, first.day]),
  ).toEqual([
    ["arena", "Alice", "2026-12-28"],
    ["shard", "Alice", "2026-12-26"],
  ]);
  expect(body.openTier).toBe(5);
});

test("lately is newest first, without places or vanilla advancements", async () => {
  const body = OverviewLatelyResponseSchema.parse(
    await answer(OVERVIEW_LATELY_API_PATH, (db) => {
      const alice = addPlayer(db, 1, "Alice");
      addForge(db, alice, 1, "2026-12-30T20:00:00.000Z");
      addForge(db, alice, 2, "2026-12-29T20:00:00.000Z");
      addTown(db, { name: "Farside", claims: 4, owner: "Alice" });
      addTown(db, { name: "Oldtown", claims: 0, owner: "Alice" });
      for (const [id, namespace, title] of [
        ["a", "minecraft", "The End?"],
        ["b", "thestorm", "First Steps"],
      ] as const)
        db.run(
          `INSERT INTO advancement_events VALUES (?, '2026-12-28T20:00:00.000Z', ?,
             'Alice', 'k', ?, 'a_survival', ?)`,
          [id, alice, namespace, title],
        );
      // Newer than the rest, but joining grants it: it opens the Spells tab.
      db.run(
        `INSERT INTO advancement_events VALUES ('d', '2026-12-30T22:00:00.000Z',
           ?, 'Alice', 'thestorm:d_spells', 'thestorm', 'd_spells', 'Spells')`,
        [alice],
      );
      // Newer than the rest, but it says where Alice went.
      db.run(
        `INSERT INTO advancement_events VALUES ('c', '2026-12-30T21:00:00.000Z',
           ?, 'Alice', 'thestorm:a_survival/worlds/frontier', 'thestorm',
           'a_survival', 'Frontier')`,
        [alice],
      );
    }),
  );
  expect(body.items.map(({ kind, day }) => [kind, day])).toEqual([
    ["shard", "2026-12-29"],
    ["advancement", "2026-12-28"],
    ["founded", "2026-12-20"],
  ]);
});
