import { Database } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "vitest";
import samples from "#contracts/ingest-samples.json" with { type: "json" };
import type { StoredIngestBatch } from "@shepherdjerred/storm-stats/server/ingest/ack.ts";
import { INGEST_CONTRACT } from "@shepherdjerred/storm-stats/shared/contract.ts";
import * as details from "@shepherdjerred/storm-stats/shared/ingest-details.ts";
import {
  IngestBatchSchema,
  type IngestEvent,
} from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import {
  SurvivalRunPlayerSchema,
  SurvivalRunSchema,
  SurvivalUpgradesSchema,
} from "@shepherdjerred/storm-stats/shared/ingest/arena-runs.ts";
import { initializeDetailSchema } from "@shepherdjerred/storm-stats/server/details/schema.ts";
import { ingestBatchInTransaction } from "@shepherdjerred/storm-stats/server/ingest/batch.ts";
import { OWNER_PLAYER_UUID } from "@shepherdjerred/storm-stats/server/hygiene.ts";
import { initializeSchema } from "@shepherdjerred/storm-stats/server/schema.ts";

// Alice and Bob are the players in contracts/ingest-samples.json.
const ALICE = "6f1c2a4e-1b2d-4c3e-8f4a-5b6c7d8e9f01";
const BOB = "0a9b8c7d-6e5f-4a3b-9c2d-1e0f9a8b7c6d";
const TOWN = "77777777-0000-4000-8000-000000000001";

const POPULATED = IngestBatchSchema.parse(samples.populated);

let db: Database;
beforeEach(() => {
  db = new Database(":memory:");
  initializeSchema(db);
});

function send(
  events: readonly IngestEvent[],
  playerSnapshots: typeof POPULATED.playerSnapshots = [],
  domainSnapshots: typeof POPULATED.domainSnapshots = null,
): StoredIngestBatch {
  return ingestBatchInTransaction(db, {
    schemaVersion: 3,
    batchId: crypto.randomUUID(),
    serverName: "The Storm",
    sentAt: "2026-12-31T20:00:00.000Z",
    events: [...events],
    playerSnapshots,
    serverSnapshot: null,
    domainSnapshots,
  });
}

/** The exporter's own sample of an event, changed and given a fresh id. */
function sample<T extends IngestEvent["type"]>(
  type: T,
  overrides: Partial<Extract<IngestEvent, { type: T }>> = {},
): IngestEvent {
  const found = POPULATED.events.find((event) => event.type === type);
  return IngestBatchSchema.shape.events.element.parse({
    ...found,
    eventId: crypto.randomUUID(),
    ...overrides,
  });
}

function reset(playerUuid: string, occurredAt: string): IngestEvent {
  return {
    type: "player_reset",
    eventId: crypto.randomUUID(),
    occurredAt,
    playerUuid,
  };
}

function chose(occurredAt: string, tier1: string): IngestEvent {
  return sample("player_specializations", {
    occurredAt,
    players: [
      { playerUuid: ALICE, skills: [{ skill: "mining", tier1, tier2: null }] },
    ],
  });
}

function rows(sql: string): unknown[] {
  return db.query(sql).all();
}

function skillSnapshot(capturedAt: string, skills: Record<string, number>) {
  const [alice] = POPULATED.playerSnapshots;
  if (alice === undefined) throw new Error("No sample player");
  return { ...alice, capturedAt, skills };
}

function townDay(claims: number, joins: number | null): IngestEvent {
  return sample("town_days", {
    days: [{ townId: TOWN, day: "2026-12-08", claims, joins }],
  });
}

function minedAt(capturedAt: string, stone: number): IngestEvent {
  return sample("player_mining", {
    occurredAt: "2026-12-13T12:00:00.000Z",
    players: [{ playerUuid: ALICE, capturedAt, mined: { stone } }],
  });
}

function visits(occurredAt: string, weekStart: string, count: number) {
  return sample("town_visits", {
    occurredAt,
    weekStart,
    towns: [{ townId: TOWN, visitors: count }],
  });
}

function optIns(occurredAt: string, playerUuids: string[]) {
  return sample("shared_play_optins", { occurredAt, playerUuids });
}

/** Every detail table that can name a player, read from the schema itself. */
function playerTables(): { name: string; column: string }[] {
  const fresh = new Database(":memory:");
  initializeDetailSchema(fresh);
  return fresh
    .query<{ name: string; column: string }, []>(
      `SELECT m.name, c.name AS "column"
       FROM sqlite_master m, pragma_table_info(m.name) c
       WHERE m.type = 'table' AND m.name <> 'player_resets'
         AND c.name IN ('player_uuid', 'owner_uuid', 'killer_uuid', 'victim_uuid')
       ORDER BY m.name`,
    )
    .all();
}

test("detail schemas match contracts/ingest-v1.json", () => {
  for (const schema of details.DETAIL_EVENT_SCHEMAS) {
    const type = schema.shape.type.value;
    expect(Object.keys(schema.shape), type).toEqual(
      INGEST_CONTRACT.eventFields[type],
    );
  }
  for (const [schema, fields] of [
    [details.TownDetailSchema, INGEST_CONTRACT.townDetailFields],
    [details.TownMemberSchema, INGEST_CONTRACT.townMemberFields],
    [details.TownLandSchema, INGEST_CONTRACT.townLandFields],
    [details.TownChunkSchema, INGEST_CONTRACT.townChunkFields],
    [details.NationSchema, INGEST_CONTRACT.nationFields],
    [details.TownDaySchema, INGEST_CONTRACT.townDayFields],
    [
      details.PlayerSpecializationsSchema,
      INGEST_CONTRACT.playerSpecializationsFields,
    ],
    [
      details.SkillSpecializationSchema,
      INGEST_CONTRACT.skillSpecializationFields,
    ],
    [details.TrackPromotionSchema, INGEST_CONTRACT.trackPromotionFields],
    [details.PlayerMiningSchema, INGEST_CONTRACT.playerMiningFields],
    [details.ShopListingSchema, INGEST_CONTRACT.shopListingFields],
    [details.SeasonalEventSchema, INGEST_CONTRACT.seasonalEventFields],
    [
      details.SeasonalCalendarEventSchema,
      INGEST_CONTRACT.seasonalCalendarEventFields,
    ],
    [
      details.SeasonalCalendarEventSchema.shape.activities.element,
      INGEST_CONTRACT.seasonalCalendarActivityFields,
    ],
    [
      details.SeasonalActivityResultSchema,
      INGEST_CONTRACT.seasonalActivityResultFields,
    ],
    [details.TownVisitSchema, INGEST_CONTRACT.townVisitFields],
    [details.ItemRecipeSchema, INGEST_CONTRACT.itemRecipeFields],
    [details.RecipeIngredientSchema, INGEST_CONTRACT.recipeIngredientFields],
    [details.RwfKillSchema, INGEST_CONTRACT.rwfKillFields],
    [details.RwfFighterSchema, INGEST_CONTRACT.rwfFighterFields],
    [SurvivalRunSchema, INGEST_CONTRACT.survivalRunFields],
    [SurvivalRunPlayerSchema, INGEST_CONTRACT.survivalRunPlayerFields],
    [SurvivalUpgradesSchema, INGEST_CONTRACT.survivalUpgradeFields],
  ] as const) {
    expect(Object.keys(schema.shape)).toEqual(fields);
  }
  expect(SurvivalRunSchema.shape.ending.options).toEqual(
    INGEST_CONTRACT.survivalEndings,
  );
  expect(SurvivalRunPlayerSchema.shape.emeraldsSpent.keyType.options).toEqual(
    INGEST_CONTRACT.survivalEmeraldUses,
  );
  expect(details.TownMemberSchema.shape.role.options).toEqual(
    INGEST_CONTRACT.townRoles,
  );
});

describe("towns", () => {
  test("a newer roster replaces the last one and a late one is ignored", () => {
    send([sample("town_details")]);
    expect(rows("SELECT player_uuid, role FROM town_members")).toHaveLength(2);
    expect(rows("SELECT nation_id, town_id FROM nation_towns")).toHaveLength(1);
    expect(rows("SELECT chunks_json FROM town_land")).toEqual([
      { chunks_json: '[{"x":12,"z":-4},{"x":12,"z":-3}]' },
    ]);

    send([
      sample("town_details", {
        occurredAt: "2026-12-09T13:00:00.000Z",
        towns: [],
        nations: [],
      }),
    ]);
    send([sample("town_details", { occurredAt: "2026-12-09T12:30:00.000Z" })]);
    for (const table of ["town_details", "town_members", "town_land"]) {
      expect(rows(`SELECT * FROM ${table}`), table).toEqual([]);
    }
  });

  test("a town keeps its claim limit, and has none while the game sends none", () => {
    send([sample("town_details")]);
    const limits = "SELECT name, claim_limit FROM town_details ORDER BY name";
    expect(rows(limits)).toEqual([
      { name: "Bob's Camp", claim_limit: 9 },
      { name: "Exampleton", claim_limit: 48 },
    ]);

    send([
      sample("town_details", {
        occurredAt: "2026-12-09T13:00:00.000Z",
        towns: [
          {
            townId: TOWN,
            name: "Exampleton",
            kind: "town",
            members: [],
            land: [],
          },
        ],
        nations: [],
      }),
    ]);
    expect(rows(limits)).toEqual([{ name: "Exampleton", claim_limit: null }]);
  });

  test("a limit of zero is stored, so one town can't hold back the rest", () => {
    send([
      sample("town_details", {
        towns: [
          {
            townId: TOWN,
            name: "Exampleton",
            kind: "town",
            claimLimit: 0,
            members: [],
            land: [],
          },
        ],
        nations: [],
      }),
    ]);
    expect(rows("SELECT claim_limit FROM town_details")).toEqual([
      { claim_limit: 0 },
    ]);
  });

  test("a database from before claim limits gains the column", () => {
    const old = new Database(":memory:");
    old.run(
      "CREATE TABLE town_details (town_id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL); INSERT INTO town_details VALUES ('a', 'Exampleton', 'town');",
    );
    initializeSchema(old);
    initializeSchema(old);
    expect(
      old.query("SELECT name, claim_limit FROM town_details").all(),
    ).toEqual([{ name: "Exampleton", claim_limit: null }]);
    old.close();
  });

  test("towns in historical custody are refused", () => {
    const heritage = {
      townId: TOWN,
      name: "Old Keep",
      kind: "heritage",
      members: [],
      land: [],
    };
    expect(details.TownDetailSchema.safeParse(heritage).success).toBe(false);
  });

  test("a day keeps its highest counts, in any order", () => {
    send([townDay(4, null)]);
    send([townDay(6, 2)]);
    send([townDay(3, 1)]);
    send([townDay(1, null)]);
    expect(rows("SELECT claims, joins FROM town_days")).toEqual([
      { claims: 6, joins: 2 },
    ]);
  });
});

describe("town visits", () => {
  test("a week keeps its highest count", () => {
    send([visits("2026-12-07T08:00:00.000Z", "2026-11-30", 9)]);
    send([visits("2026-12-08T08:00:00.000Z", "2026-11-30", 7)]);
    expect(rows("SELECT week_start, visitors FROM town_visits")).toEqual([
      { week_start: "2026-11-30", visitors: 9 },
    ]);
  });

  test("a database that counted visits keeps its weeks and takes new ones", () => {
    db.run("ALTER TABLE town_visits RENAME COLUMN visitors TO visits");
    db.run("INSERT INTO town_visits VALUES (?, '2026-11-23', 8)", [TOWN]);

    initializeSchema(db);
    send([visits("2026-12-07T08:00:00.000Z", "2026-11-30", 9)]);

    expect(
      rows("SELECT visitors FROM town_visits ORDER BY week_start"),
    ).toEqual([{ visitors: 8 }, { visitors: 9 }]);
  });

  test("a number small enough to give away who came is refused", () => {
    expect(() => visits("2026-12-08T08:00:00.000Z", "2026-11-30", 4)).toThrow(
      "visitors",
    );
  });

  test("a week that is still running in Pacific time is refused", () => {
    // 23:59 on Sunday, then midnight.
    expect(() => visits("2026-12-07T07:59:00.000Z", "2026-11-30", 5)).toThrow(
      "over",
    );
    expect(() => visits("2026-12-20T00:00:00.000Z", "2026-12-01", 5)).toThrow(
      "Monday",
    );
  });
});

test("the newest list of who shares play partners is the only one", () => {
  send([optIns("2026-12-09T12:00:00.000Z", [ALICE, BOB, OWNER_PLAYER_UUID])]);
  expect(rows("SELECT * FROM shared_play_optins")).toHaveLength(2);
  send([optIns("2026-12-09T13:00:00.000Z", [BOB])]);
  send([optIns("2026-12-09T12:30:00.000Z", [ALICE])]);
  expect(rows("SELECT * FROM shared_play_optins")).toEqual([
    { player_uuid: BOB },
  ]);
});

describe("survival runs", () => {
  const run = POPULATED.events.find(
    (event) =>
      event.type === "arena_run_completed" && event.mode === "survival",
  );
  if (run?.type !== "arena_run_completed") throw new Error("No sample run");

  test("a run sent again under a new event id counts once", () => {
    send([run]);
    send([{ ...run, eventId: crypto.randomUUID() }]);
    expect(
      rows("SELECT ending, districts_json, waves_cleared FROM arena_runs"),
    ).toEqual([
      { ending: "fallen", districts_json: '["market"]', waves_cleared: 11 },
    ]);
    const [alice, ...others] = rows(
      `SELECT emeralds_earned, round_reached, districts_opened, box_pulls,
              emeralds_spent_json ->> 'districts' AS on_districts,
              death_causes_json ->> 'unknown' AS unexplained,
              upgrades_json ->> 'talents' AS talents
       FROM arena_run_players ORDER BY kills DESC`,
    );
    expect(others).toHaveLength(1);
    expect(alice).toEqual({
      emeralds_earned: 48,
      round_reached: 11,
      districts_opened: 1,
      box_pulls: 1,
      on_districts: 40,
      unexplained: 1,
      talents: 2,
    });
  });

  test("a run from a game that sends no details stores them as unknown", () => {
    send([sample("arena_run_completed")]);
    expect(rows("SELECT ending, districts_json FROM arena_runs")).toEqual([
      { ending: null, districts_json: null },
    ]);
    expect(
      rows(
        "SELECT 1 FROM stats_collection_coverage WHERE stream = 'survival_runs'",
      ),
    ).toEqual([]);
  });

  test("a won run, or causes that don't add up to the deaths, are refused", () => {
    expect(() =>
      sample("arena_run_completed", { ...run, victory: true }),
    ).toThrow("wasn't won");
    const players = run.players.map((player) => ({ ...player, deaths: 5 }));
    expect(() => sample("arena_run_completed", { ...run, players })).toThrow(
      "add up",
    );
  });
});

describe("daily values", () => {
  test("skill levels keep each Pacific day's last change", () => {
    send(
      [],
      [
        skillSnapshot("2026-12-10T07:00:00.000Z", { mining: 10, axes: 1 }), // Dec 9
        skillSnapshot("2026-12-10T09:00:00.000Z", { axes: 1, mining: 10 }), // same
        skillSnapshot("2026-12-11T09:00:00.000Z", { mining: 11, axes: 1 }),
        skillSnapshot("2026-12-11T20:00:00.000Z", { mining: 14, axes: 1 }),
        skillSnapshot("2026-12-11T12:00:00.000Z", { mining: 12, axes: 1 }), // late
        skillSnapshot("2026-12-12T12:00:00.000Z", {}), // not readable
      ],
    );
    expect(rows("SELECT day, values_json FROM daily_skill_levels")).toEqual([
      { day: "2026-12-09", values_json: '{"axes":1,"mining":10}' },
      { day: "2026-12-11", values_json: '{"axes":1,"mining":14}' },
    ]);
  });

  test("a value seen again outlasts a late observation from that day", () => {
    send([
      minedAt("2026-12-11T17:00:00.000Z", 5), // 09:00 Pacific
      minedAt("2026-12-12T04:00:00.000Z", 5), // 20:00
      minedAt("2026-12-11T23:00:00.000Z", 4), // 15:00, delivered late
    ]);
    expect(rows("SELECT day, values_json FROM daily_mining")).toEqual([
      { day: "2026-12-11", values_json: '{"stone":5}' },
    ]);
  });

  test("mining is dated by when the counts were true, not when they arrived", () => {
    send([
      minedAt("2026-12-10T12:00:00.000Z", 5),
      minedAt("2026-12-12T12:00:00.000Z", 9),
    ]);
    expect(rows("SELECT day, values_json FROM daily_mining")).toEqual([
      { day: "2026-12-10", values_json: '{"stone":5}' },
      { day: "2026-12-12", values_json: '{"stone":9}' },
    ]);
  });
});

test("a replayed older event leaves newer specializations", () => {
  send([chose("2026-12-10T12:00:00.000Z", "newer")]);
  send([chose("2026-12-09T12:00:00.000Z", "older")]);
  expect(rows("SELECT tier1 FROM player_specializations")).toEqual([
    { tier1: "newer" },
  ]);
});

test("a later result replaces the event's standings", () => {
  send([sample("seasonal_result")]);
  expect(rows("SELECT * FROM seasonal_standings")).toHaveLength(3);
  send([
    sample("seasonal_result", {
      occurredAt: "2026-12-10T12:00:00.000Z",
      complete: true,
      activities: [],
    }),
  ]);
  send([sample("seasonal_result")]);
  expect(rows("SELECT * FROM seasonal_standings")).toEqual([]);
  expect(rows("SELECT complete FROM seasonal_results")).toEqual([
    { complete: 1 },
  ]);
});

test("a newer set of recipes replaces the stored one", () => {
  const one = {
    item: "glass",
    makes: 1,
    smelted: true,
    ingredients: [{ anyOf: ["sand"], needs: 1 }],
  };
  send([sample("item_recipes")]);
  expect(rows("SELECT item FROM item_recipes")).toHaveLength(2);
  send([
    sample("item_recipes", {
      occurredAt: "2026-12-10T12:00:00.000Z",
      recipes: [one],
    }),
  ]);
  send([sample("item_recipes")]);
  expect(rows("SELECT * FROM item_recipes")).toEqual([
    {
      item: "glass",
      makes: 1,
      smelted: 1,
      ingredients_json: '[{"anyOf":["sand"],"needs":1}]',
    },
  ]);
});

test("every stream says when tracking began", () => {
  send(POPULATED.events, POPULATED.playerSnapshots);
  const since = Object.fromEntries(
    db
      .query<{ stream: string; tracked_since: string }, []>(
        "SELECT stream, tracked_since FROM stats_collection_coverage",
      )
      .all()
      .map((row) => [row.stream, row.tracked_since]),
  );
  const now = "2026-12-09T12:00:00.000Z";
  expect(since).toMatchObject({
    towns: now,
    town_claims: now,
    town_joins: "2026-12-08T20:15:00.000Z",
    skill_levels: now,
    specializations: now,
    track_promotions: "2026-12-02T18:00:00.000Z",
    mining: "2026-12-09T11:40:00.000Z",
    shop_listings: now,
    seasonal_calendar: now,
    seasonal_results: now,
    survival_runs: now,
    town_visits: "2026-12-02T18:00:00.000Z",
    shared_play: now,
    rwf_kills: "2026-12-09T11:41:00.000Z",
    item_recipes: now,
  });
});

function tablesWith(playerUuid: string): string[] {
  return playerTables()
    .filter(
      ({ name, column }) =>
        db
          .query(`SELECT 1 FROM ${name} WHERE ${column} = ?`)
          .get(playerUuid) !== null,
    )
    .map(({ name }) => name);
}

describe("player reset", () => {
  test("removes one player everywhere and refuses what was seen before it", () => {
    send(
      POPULATED.events,
      POPULATED.playerSnapshots,
      POPULATED.domainSnapshots,
    );
    expect(tablesWith(ALICE)).toEqual(playerTables().map(({ name }) => name));
    send([reset(ALICE, "2026-12-09T15:00:00.000Z")]);
    expect(tablesWith(ALICE)).toEqual([]);
    expect(tablesWith(BOB)).toContain("town_members");

    // Read before the reset, delivered after it.
    const at = "2026-12-09T14:59:00.000Z";
    send(
      [
        sample("town_details", { occurredAt: at }),
        sample("player_specializations", { occurredAt: at }),
        sample("track_promotions", { occurredAt: at }),
        sample("player_mining", { occurredAt: at }),
        sample("shop_listings", { occurredAt: at }),
        sample("seasonal_result", { occurredAt: at }),
        sample("shared_play_optins", { occurredAt: at }),
        sample("rwf_kills", { occurredAt: at }),
      ],
      POPULATED.playerSnapshots,
    );
    expect(tablesWith(ALICE)).toEqual([]);
  });

  test("keeps what the player did after it", () => {
    send([], [skillSnapshot("2026-12-20T12:00:00.000Z", { mining: 2 })]);
    send([reset(ALICE, "2026-12-19T12:00:00.000Z")]);
    expect(rows("SELECT values_json FROM daily_skill_levels")).toEqual([
      { values_json: '{"mining":2}' },
    ]);
  });

  test("refuses promotions from before it in an event dated after it", () => {
    const promotion = {
      playerUuid: ALICE,
      track: "mechanic",
      level: 1,
      price: 500,
    };
    send([reset(ALICE, "2026-12-19T12:00:00.000Z")]);
    send([
      sample("track_promotions", {
        occurredAt: "2026-12-20T12:00:00.000Z",
        promotions: [
          { ...promotion, ledgerId: 1, at: "2026-12-18T12:00:00.000Z" },
          { ...promotion, ledgerId: 2, at: "2026-12-19T13:00:00.000Z" },
        ],
      }),
    ]);
    expect(rows("SELECT ledger_id FROM track_promotions")).toEqual([
      { ledger_id: 2 },
    ]);
  });
});
