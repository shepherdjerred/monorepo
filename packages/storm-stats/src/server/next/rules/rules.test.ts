import { afterAll, expect, test } from "vitest";
import { OWNER_PLAYER_UUID } from "@shepherdjerred/storm-stats/server/hygiene.ts";
import { StormStatsStore } from "@shepherdjerred/storm-stats/server/store.ts";
import { toPacificDay } from "@shepherdjerred/storm-stats/server/time.ts";
import { RECORDS_BEGAN_AT } from "./records-began.ts";
import { countedPlayers, topPlayers } from "./rankings.ts";
import {
  sinceStatsStart,
  STATS_START_AT,
  STATS_START_DAY,
} from "./since-2026.ts";

const store = StormStatsStore.open(":memory:");
afterAll(() => {
  store.close();
});

test("2026 starts at midnight Pacific", () => {
  const before = new Date(Date.parse(STATS_START_AT) - 1);
  expect(toPacificDay(STATS_START_AT)).toBe(STATS_START_DAY);
  expect(toPacificDay(before)).toBe("2025-12-31");

  const kept = store.read((db) => {
    db.run(
      `CREATE TEMP TABLE dated (occurred_at TEXT, pacific_day TEXT, label TEXT)`,
    );
    const insert = db.query("INSERT INTO dated VALUES (?, ?, ?)");
    for (const [at, label] of [
      [before.toISOString(), "last of 2025"],
      [STATS_START_AT, "first of 2026"],
    ] as const) {
      insert.run(at, toPacificDay(at), label);
    }
    return (["occurred_at", "pacific_day"] as const).map((column) =>
      db
        .query<{ label: string }, []>(
          `SELECT label FROM dated WHERE ${sinceStatsStart(column)}`,
        )
        .all()
        .map((row) => row.label),
    );
  });
  expect(kept).toEqual([["first of 2026"], ["first of 2026"]]);
});

const unnamed = {
  uuid: "11111111-1111-4111-8111-111111111111",
  name: "Player-11111111",
};
const npc = { uuid: "22222222-2222-2222-8222-222222222222", name: "Guard" };
const owner = { uuid: OWNER_PLAYER_UUID, name: "Owner" };
const first = { uuid: "33333333-3333-4333-8333-333333333333", name: "Tester1" };
const second = {
  uuid: "44444444-4444-4444-8444-444444444444",
  name: "Tester2",
};
const third = { uuid: "55555555-5555-4555-8555-555555555555", name: "Tester3" };
const rows = [unnamed, npc, owner, first, second, third];

test("a ranking drops unnamed players and NPCs before the cut", () => {
  const ranked = store.read((db) => {
    const add = db.query(
      `INSERT INTO players (uuid, name, name_lower, first_seen_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?)`,
    );
    const play = db.query(
      `INSERT INTO sessions (session_id, player_uuid, player_name, started_at)
       VALUES (?, ?, ?, ?)`,
    );
    for (const { uuid, name } of rows) {
      add.run(
        uuid,
        name,
        name.toLowerCase(),
        RECORDS_BEGAN_AT,
        RECORDS_BEGAN_AT,
      );
      play.run(uuid, uuid, name, RECORDS_BEGAN_AT);
    }
    return topPlayers(db, rows, 2);
  });
  expect(ranked).toEqual([first, second]);
});

test("a total counts unnamed players, not NPCs or excluded accounts", () => {
  expect(countedPlayers(rows)).toEqual([unnamed, first, second, third]);
});
