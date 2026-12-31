import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "vitest";
import { IngestBatchSchema } from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import { createPublicApp } from "@shepherdjerred/storm-stats/server/app.ts";
import { ingestBatchInTransaction } from "@shepherdjerred/storm-stats/server/ingest/batch.ts";
import { initializeSchema } from "@shepherdjerred/storm-stats/server/schema.ts";
import { StormStatsStore } from "@shepherdjerred/storm-stats/server/store.ts";
import {
  createTestSkinTextures,
  requestJson,
} from "@shepherdjerred/storm-stats/server/test-harness.ts";

const ALICE = "7d2e3f4a-5b6c-4d7e-8f90-a1b2c3d4e5f6";
const BOB = "0a9b8c7d-6e5f-4a3b-9c2d-1e0f9a8b7c6d";
const BUILT = "2026-12-20T12:00:00.000Z";

const central = {
  name: "Central",
  kind: "public",
  ownerName: null,
  townName: null,
  gateCount: 3,
};
const owners = [
  { ownerUuid: ALICE, gates: 2, newestBuiltAt: BUILT },
  { ownerUuid: BOB, gates: 1, newestBuiltAt: null },
];

function batch(
  capturedAt: string,
  networks: unknown[],
  events: unknown[] = [],
) {
  return IngestBatchSchema.parse({
    schemaVersion: 3,
    batchId: crypto.randomUUID(),
    serverName: "The Storm",
    sentAt: capturedAt,
    events,
    playerSnapshots: [],
    serverSnapshot: null,
    domainSnapshots: {
      capturedAt,
      shopMarket: null,
      creativePlots: null,
      stargateNetworks: networks,
      rwfBots: null,
      rwfMaps: null,
    },
  });
}

function reset(occurredAt: string) {
  return {
    type: "player_reset",
    eventId: crypto.randomUUID(),
    occurredAt,
    playerUuid: ALICE,
  };
}

let db = new Database(":memory:");
function open(): void {
  db = new Database(":memory:");
  initializeSchema(db);
}
afterEach(() => {
  db.close();
});

function stored() {
  return db
    .query(
      "SELECT owner_uuid, gates, newest_built_at FROM stargate_gate_owners ORDER BY owner_uuid",
    )
    .all();
}
const bobs = { owner_uuid: BOB, gates: 1, newest_built_at: null };
const alices = { owner_uuid: ALICE, gates: 2, newest_built_at: BUILT };

test("each snapshot replaces the gate owners, and none sent means unknown", () => {
  open();
  const known = () =>
    db.query("SELECT name, gate_owners_known FROM stargate_networks").all();
  ingestBatchInTransaction(
    db,
    batch("2026-12-21T12:00:00Z", [{ ...central, gateOwners: owners }]),
  );
  expect(stored()).toEqual([bobs, alices]);
  expect(known()).toEqual([{ name: "Central", gate_owners_known: 1 }]);

  ingestBatchInTransaction(db, batch("2026-12-21T13:00:00Z", [central]));
  expect(stored()).toEqual([]);
  expect(known()).toEqual([{ name: "Central", gate_owners_known: 0 }]);
});

test("a reset removes a player's gates, but not those built after it", () => {
  open();
  const sent = [{ ...central, gateOwners: owners }];
  ingestBatchInTransaction(db, batch("2026-12-21T12:00:00Z", sent));
  ingestBatchInTransaction(
    db,
    batch("2026-12-21T12:30:00Z", sent, [reset("2026-12-21T13:00:00Z")]),
  );
  expect(stored()).toEqual([bobs]);

  ingestBatchInTransaction(db, batch("2026-12-21T14:00:00Z", sent));
  expect(stored()).toEqual([bobs, alices]);
  ingestBatchInTransaction(
    db,
    IngestBatchSchema.parse({
      ...batch("2026-12-21T14:00:00Z", []),
      events: [reset("2026-12-21T13:30:00Z")],
      domainSnapshots: null,
    }),
  );
  expect(stored()).toEqual([bobs, alices]);
});

test("the public answers that list networks never name a gate owner", async () => {
  open();
  const store = StormStatsStore.open(":memory:");
  store.ingestBatch(
    batch("2026-12-21T12:00:00Z", [{ ...central, gateOwners: owners }]),
  );
  const app = createPublicApp({
    store,
    skinTextures: createTestSkinTextures(store),
    publicEnabled: () => Promise.resolve(true),
    now: () => new Date("2026-12-21T12:05:00Z"),
  });
  for (const path of ["/api/v1/economy", "/api/v1/overview"]) {
    const answer = JSON.stringify(await requestJson(app, path));
    expect(answer, path).not.toContain(ALICE);
    expect(answer, path).not.toContain(BOB);
    expect(answer, path).not.toContain("gateOwners");
  }
  expect(JSON.stringify(await requestJson(app, "/api/v1/economy"))).toContain(
    "Central",
  );
  store.close();
});

test("a database from before gate owners gains the column", () => {
  db = new Database(":memory:");
  db.run(
    "CREATE TABLE stargate_networks (name TEXT PRIMARY KEY, kind TEXT NOT NULL, owner_name TEXT, town_name TEXT, gate_count INTEGER NOT NULL DEFAULT 0); INSERT INTO stargate_networks VALUES ('Central', 'public', NULL, NULL, 3);",
  );
  initializeSchema(db);
  initializeSchema(db);
  expect(
    db.query("SELECT name, gate_owners_known FROM stargate_networks").all(),
  ).toEqual([{ name: "Central", gate_owners_known: 0 }]);
});
