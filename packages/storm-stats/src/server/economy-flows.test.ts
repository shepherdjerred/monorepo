import { Database } from "bun:sqlite";
import { beforeEach, expect, test } from "vitest";
import { INGEST_CONTRACT } from "@shepherdjerred/storm-stats/shared/contract.ts";
import { publicFlows } from "@shepherdjerred/storm-stats/server/queries/economy-history.ts";
import { initializeSchema } from "@shepherdjerred/storm-stats/server/schema.ts";
import { ingestBatchInTransaction } from "@shepherdjerred/storm-stats/server/ingest/batch.ts";

let db: Database;
beforeEach(() => {
  db = new Database(":memory:");
  initializeSchema(db);
});

function flow(day: string, reason: string, inflows: number) {
  return { day, reason, inflows, outflows: 0, net: inflows };
}

function send(capturedAt: string, dailyFlows: ReturnType<typeof flow>[]) {
  ingestBatchInTransaction(db, {
    batchId: crypto.randomUUID(),
    sentAt: capturedAt,
    serverName: "The Storm",
    schemaVersion: 3,
    events: [],
    playerSnapshots: [],
    domainSnapshots: null,
    serverSnapshot: {
      capturedAt,
      onlinePlayers: [],
      maxPlayers: 100,
      townsCount: 0,
      towns: [],
      health: null,
      economy: {
        totalPlayerCrystals: 0,
        totalTownCrystals: 0,
        totalRwfCredits: 0,
        activeChestShops: 0,
        dailyFlows,
      },
    },
  });
}

function stored() {
  return db
    .query("SELECT * FROM economy_daily_flows ORDER BY day, reason")
    .all();
}

test("grouped totals replace the ungrouped ones for their days", () => {
  send("2026-12-12T14:00:00.000Z", [
    flow("2026-11-01", "shop:1:sell", 5),
    flow("2026-12-10", "shop:1:sell", 6),
    // Its only payment is gone once that player resets.
    flow("2026-12-11", "quest:example", 7),
    flow("2026-12-12", "shop:1:sell", 10),
    flow("2026-12-12", "shop:2:sell", 20),
  ]);
  send("2026-12-12T15:00:00.000Z", [
    flow("2026-12-10", "shop:", 6),
    flow("2026-12-12", "shop:", 31),
  ]);
  expect(stored()).toEqual([
    flow("2026-11-01", "shop:1:sell", 5),
    flow("2026-12-10", "shop:", 6),
    flow("2026-12-12", "shop:", 31),
  ]);
});

test("a day at the start of the window that lost its only payment is dropped", () => {
  send("2026-12-12T14:00:00.000Z", [
    flow("2026-11-12", "quest:example", 4),
    flow("2026-11-13", "quest:example", 7),
    flow("2026-12-12", "shop:", 31),
  ]);
  send("2026-12-12T15:00:00.000Z", [flow("2026-12-12", "shop:", 31)]);
  expect(stored()).toEqual([
    flow("2026-11-12", "quest:example", 4),
    flow("2026-12-12", "shop:", 31),
  ]);
});

test("an ungrouped snapshot that arrives late is not added to a grouped day", () => {
  send("2026-12-12T15:00:00.000Z", [flow("2026-12-12", "shop:", 31)]);
  send("2026-12-12T14:00:00.000Z", [
    flow("2026-12-11", "shop:1:sell", 5),
    flow("2026-12-12", "shop:1:sell", 10),
  ]);
  expect(stored()).toEqual([
    flow("2026-12-11", "shop:1:sell", 5),
    flow("2026-12-12", "shop:", 31),
  ]);
});

test("a snapshot without totals, as when the game can't read them, keeps history", () => {
  send("2026-12-12T14:00:00.000Z", [flow("2026-12-12", "shop:", 31)]);
  send("2026-12-12T15:00:00.000Z", []);
  expect(stored()).toEqual([flow("2026-12-12", "shop:", 31)]);
});

test("today's Economy page still knows the grouped reasons", () => {
  const sources = INGEST_CONTRACT.economyFlowReasons.map(
    (reason) => publicFlows([flow("2026-12-12", reason, 1)])[0]?.reason,
  );
  expect(sources).toEqual([
    "starting_balance",
    "skills",
    "administration",
    "quests",
    "seasonal",
    "shops",
    "arena",
    "minigames",
    "tracks",
    "other",
    "other",
    "towns",
    "other",
    "other",
    "other",
  ]);
});
