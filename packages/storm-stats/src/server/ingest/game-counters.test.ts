import { Database } from "bun:sqlite";
import { expect, test } from "vitest";
import {
  IngestBatchSchema,
  type IngestBatch,
  type IngestEvent,
} from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import {
  GameCountersEventSchema,
  type GameCountersEvent,
} from "@shepherdjerred/storm-stats/shared/ingest-game-counters.ts";
import { createIngestApp } from "@shepherdjerred/storm-stats/server/app.ts";
import { initializeSchema } from "@shepherdjerred/storm-stats/server/schema.ts";
import { StormStatsStore } from "@shepherdjerred/storm-stats/server/store.ts";
import { ingestBatchInTransaction } from "./batch.ts";

const KEY = "launch_tower_flights";
const PLAYER = "af1c2a4e-1b2d-4c3e-8f4a-5b6c7d8e9f01";

function counters(
  overrides: Partial<GameCountersEvent> = {},
): GameCountersEvent {
  return {
    type: "game_counters",
    eventId: crypto.randomUUID(),
    occurredAt: "2026-12-31T07:25:00.000Z",
    bucketStart: "2026-12-31T07:00:00.000Z",
    counts: [
      { key: KEY, subkey: "h", world: "skylands", count: 3 },
      { key: KEY, subkey: "i1", world: "skylands", count: 1 },
    ],
    tracked: [{ key: KEY, since: "2026-12-30T20:00:00.000Z" }],
    ...overrides,
  };
}

function batchOf(events: IngestEvent[]): IngestBatch {
  return {
    schemaVersion: 3,
    batchId: crypto.randomUUID(),
    serverName: "The Storm",
    sentAt: "2026-12-31T07:25:01.000Z",
    events,
    playerSnapshots: [],
    serverSnapshot: null,
    domainSnapshots: null,
  };
}

function openDatabase(): Database {
  const db = new Database(":memory:");
  initializeSchema(db);
  return db;
}

test("a resent batch does not count twice, and later counts add to the hour", () => {
  const db = openDatabase();
  const first = batchOf([counters()]);
  expect(ingestBatchInTransaction(db, first)).toMatchObject({
    acceptedEvents: 1,
    duplicateEvents: 0,
  });
  expect(ingestBatchInTransaction(db, first)).toMatchObject({
    acceptedEvents: 0,
    duplicateEvents: 1,
  });
  // The same event resent inside a different batch is still one event.
  ingestBatchInTransaction(db, batchOf(first.events));
  ingestBatchInTransaction(
    db,
    batchOf([
      counters({
        occurredAt: "2026-12-31T07:30:00.000Z",
        counts: [{ key: KEY, subkey: "h", world: "skylands", count: 2 }],
      }),
    ]),
  );
  expect(
    db
      .query(
        "SELECT subkey, world, bucket_start, pacific_day, count FROM game_counters ORDER BY subkey",
      )
      .all(),
  ).toEqual([
    {
      subkey: "h",
      world: "skylands",
      bucket_start: "2026-12-31T07:00:00.000Z",
      pacific_day: "2026-12-30",
      count: 5,
    },
    {
      subkey: "i1",
      world: "skylands",
      bucket_start: "2026-12-31T07:00:00.000Z",
      pacific_day: "2026-12-30",
      count: 1,
    },
  ]);
});

test("coverage starts when the game began counting and waits for a backlog", () => {
  const db = openDatabase();
  const coverage = () =>
    db
      .query(
        "SELECT tracked_since, updated_at FROM stats_collection_coverage WHERE stream = ?",
      )
      .get(`counter:${KEY}`);

  ingestBatchInTransaction(db, batchOf([counters({ tracked: [] })]));
  expect(coverage()).toBeNull();
  ingestBatchInTransaction(db, batchOf([counters({ counts: [] })]));
  expect(coverage()).toEqual({
    tracked_since: "2026-12-30T20:00:00.000Z",
    updated_at: "2026-12-31T07:25:00.000Z",
  });
});

test.each([
  ["a UUID", { subkey: PLAYER }],
  ["an undashed UUID", { subkey: PLAYER.replaceAll("-", "") }],
  ["coordinates", { subkey: "10:64:-200" }],
  ["mixed case text", { subkey: "Alice" }],
  ["a raw world name", { world: "arena_7" }],
  ["a zero count", { count: 0 }],
  ["a player field", { playerUuid: PLAYER }],
])("refuses %s", (_name, override) => {
  const row = { key: KEY, subkey: "h", world: "skylands", count: 1 };
  const event = { ...counters(), counts: [{ ...row, ...override }] };
  expect(GameCountersEventSchema.safeParse(event).success).toBe(false);
});

test("refuses duplicate rows and a bucket that is not a whole hour", () => {
  const row = { key: KEY, subkey: "h", world: "skylands", count: 1 };
  for (const override of [
    { counts: [row, row] },
    { bucketStart: "2026-12-31T07:05:00.000Z" },
  ]) {
    expect(
      IngestBatchSchema.safeParse({
        ...batchOf([]),
        events: [{ ...counters(), ...override }],
      }).success,
    ).toBe(false);
  }
});

test("announces the capabilities the game waits for", async () => {
  const store = StormStatsStore.open(":memory:");
  const ingestToken = "storm-stats-test-game-counters";
  try {
    const app = createIngestApp({
      store,
      ingestToken,
      ingestEnabled: async () => true,
      staffRetentionMode: async () => "report",
    });
    const response = await app.request("/api/v1/ingest/capabilities", {
      headers: { authorization: `Bearer ${ingestToken}` },
    });
    expect(await response.json()).toMatchObject({
      arenaRunDetails: true,
      duelMatches: true,
      details: true,
      townClaimLimits: true,
      gateOwners: true,
      gameCounters: true,
      sharedPlay: true,
      rwfKills: true,
      tradeShops: true,
      seasonalResults: true,
      recipes: true,
      townVisits: true,
    });
  } finally {
    store.close();
  }
});
