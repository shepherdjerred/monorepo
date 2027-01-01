import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import samples from "#contracts/ingest-samples.json" with { type: "json" };
import { INGEST_CONTRACT } from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  FeatureActionEventSchema,
  FriendPairSchema,
  InsightsSnapshotEventSchema,
  ShopTradeSchema,
} from "@shepherdjerred/storm-stats/shared/ingest-gameplay.ts";
import {
  IngestBatchSchema,
  type IngestBatch,
  type IngestEvent,
} from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import {
  MONITOR_BOT_UUIDS,
  OWNER_PLAYER_UUID,
} from "@shepherdjerred/storm-stats/server/hygiene.ts";
import { initializeSchema } from "@shepherdjerred/storm-stats/server/schema.ts";
import { ingestBatchInTransaction } from "./batch.ts";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const NPC = "33333333-3333-2333-8333-333333333333";
const FIRST = "2026-12-12T14:00:00.000Z";
const LATER = "2026-12-12T15:00:00.000Z";

function batch(...events: IngestEvent[]): IngestBatch {
  return {
    batchId: crypto.randomUUID(),
    sentAt: LATER,
    serverName: "The Storm",
    schemaVersion: 3,
    events,
    serverSnapshot: null,
    domainSnapshots: null,
    playerSnapshots: [],
  };
}

function snapshot(): Extract<IngestEvent, { type: "insights_snapshot" }> {
  return {
    type: "insights_snapshot",
    eventId: crypto.randomUUID(),
    occurredAt: FIRST,
    friendships: [{ playerLow: A, playerHigh: B, since: FIRST }],
    trades: [],
    moreTrades: false,
  };
}

function flow(day: string, inflows: number) {
  return { day, reason: "grant", inflows, outflows: 0, net: inflows };
}

describe("gameplay analytics ingest", () => {
  let db: Database;
  beforeEach(() => {
    db = new Database(":memory:");
    initializeSchema(db);
  });
  afterEach(() => {
    db.close();
  });

  test("requires the registered feature and action together, without free text", () => {
    expect(Object.keys(FeatureActionEventSchema.shape)).toEqual(
      INGEST_CONTRACT.eventFields.feature_action,
    );
    expect(Object.keys(InsightsSnapshotEventSchema.shape)).toEqual(
      INGEST_CONTRACT.eventFields.insights_snapshot,
    );
    expect(Object.keys(FriendPairSchema.shape)).toEqual(
      INGEST_CONTRACT.friendPairFields,
    );
    expect(Object.keys(ShopTradeSchema.shape)).toEqual(
      INGEST_CONTRACT.shopTradeFields,
    );
    const feature = {
      type: "feature_action",
      eventId: crypto.randomUUID(),
      occurredAt: FIRST,
      playerUuid: A,
      feature: "shops",
      action: "bought",
    } as const;
    expect(
      FeatureActionEventSchema.safeParse({ ...feature, action: "joined" })
        .success,
    ).toBe(false);
    expect(
      FeatureActionEventSchema.safeParse({ ...feature, text: "private" })
        .success,
    ).toBe(false);
    const input = batch(
      feature,
      ...[NPC, OWNER_PLAYER_UUID, ...MONITOR_BOT_UUIDS].map((playerUuid) => ({
        ...feature,
        eventId: crypto.randomUUID(),
        playerUuid,
      })),
      { ...snapshot(), occurredAt: LATER },
    );
    ingestBatchInTransaction(db, input);
    expect(ingestBatchInTransaction(db, input).duplicateEvents).toBe(
      input.events.length,
    );
    expect(
      db.query("SELECT player_uuid, action FROM feature_events").all(),
    ).toEqual([{ player_uuid: A, action: "bought" }]);
    expect(
      db
        .query(
          "SELECT * FROM stats_collection_coverage WHERE stream='features'",
        )
        .get(),
    ).toEqual({
      stream: "features",
      tracked_since: FIRST,
      updated_at: LATER,
    });
  });

  test("applies only the latest complete friend graph, including removals", () => {
    const initial = snapshot();
    initial.friendships?.push({ playerLow: A, playerHigh: NPC, since: FIRST });
    ingestBatchInTransaction(
      db,
      batch(initial, { ...snapshot(), occurredAt: LATER, friendships: null }),
    );
    expect(db.query("SELECT * FROM friendships").all()).toEqual([
      { player_low: A, player_high: B, since: FIRST },
    ]);
    ingestBatchInTransaction(
      db,
      batch({ ...snapshot(), occurredAt: LATER, friendships: [] }, snapshot()),
    );
    expect(db.query("SELECT * FROM friendships").all()).toEqual([]);
  });

  test("retains settled totals once, without trade identities or synthetic activity", () => {
    const trade = ShopTradeSchema.parse({
      tradeId: 9,
      occurredAt: FIRST,
      customerUuid: A,
      ownerUuid: B,
      source: "chest",
      direction: "sell",
      material: "DIAMOND",
      quantity: 4,
      price: 31,
    });
    const trades = [
      trade,
      { ...trade, tradeId: 10, ownerUuid: NPC },
      { ...trade, tradeId: 11, customerUuid: OWNER_PLAYER_UUID },
    ];
    ingestBatchInTransaction(
      db,
      batch(
        { ...snapshot(), trades, moreTrades: true },
        { ...snapshot(), trades, occurredAt: LATER },
      ),
    );
    expect(db.query("SELECT * FROM shop_trades").all()).toEqual([
      {
        trade_id: 9,
        occurred_at: FIRST,
        source: "chest",
        direction: "sell",
        material: "DIAMOND",
        quantity: 4,
        price: 31,
        shop_id: null,
      },
    ]);
  });

  test("a delayed economy report can fill history but cannot shrink a newer UTC total", () => {
    const day = "2026-12-12";
    for (const [capturedAt, dailyFlows] of [
      [LATER, [flow(day, 300)]],
      [FIRST, [flow(day, 100), flow("2026-12-11", 200)]],
    ] as const) {
      ingestBatchInTransaction(db, {
        ...batch(),
        serverSnapshot: {
          capturedAt,
          onlinePlayers: [],
          maxPlayers: 100,
          townsCount: 0,
          towns: [],
          health: null,
          economy: {
            totalPlayerCrystals: 500,
            totalTownCrystals: 0,
            totalRwfCredits: 0,
            activeChestShops: 0,
            dailyFlows: [...dailyFlows],
          },
        },
      });
    }
    expect(
      db.query("SELECT * FROM economy_daily_flows ORDER BY day").all(),
    ).toEqual([flow("2026-12-11", 200), flow(day, 300)]);
  });

  test("keeps the latest actual balance per Pacific day even on an out-of-order delivery", () => {
    const sample = IngestBatchSchema.parse(
      samples.populated,
    ).playerSnapshots.at(0);
    if (sample === undefined) throw new Error("Missing player sample");
    ingestBatchInTransaction(db, {
      ...batch(),
      playerSnapshots: [
        { ...sample, capturedAt: LATER, crystals: 42 },
        { ...sample, capturedAt: FIRST, crystals: 26 },
        { ...sample, capturedAt: "2026-12-12T07:59:59Z", crystals: 19 },
        {
          ...sample,
          playerUuid: OWNER_PLAYER_UUID,
          capturedAt: LATER,
          crystals: 12,
        },
      ],
    });
    expect(
      db
        .query("SELECT day, crystals FROM daily_crystal_balances ORDER BY day")
        .all(),
    ).toEqual([
      { day: "2026-12-11", crystals: 19 },
      { day: "2026-12-12", crystals: 42 },
    ]);
  });
});

test("a trade sent again gains its shop and is not counted twice", () => {
  const db = new Database(":memory:");
  db.run(
    `CREATE TABLE shop_trades (trade_id INTEGER PRIMARY KEY, occurred_at TEXT NOT NULL,
       source TEXT NOT NULL, direction TEXT NOT NULL, material TEXT NOT NULL,
       quantity INTEGER NOT NULL, price INTEGER NOT NULL);
     INSERT INTO shop_trades VALUES (9, '${FIRST}', 'admin', 'buy', 'BREAD', 4, 31)`,
  );
  initializeSchema(db);
  initializeSchema(db);
  const trade = ShopTradeSchema.parse({
    tradeId: 9,
    occurredAt: FIRST,
    customerUuid: A,
    ownerUuid: null,
    source: "admin",
    direction: "buy",
    material: "BREAD",
    quantity: 4,
    price: 31,
  });
  // The last one is late, from before the game named shops.
  for (const again of [trade, { ...trade, shopId: 7 }, trade]) {
    ingestBatchInTransaction(db, batch({ ...snapshot(), trades: [again] }));
  }
  expect(
    db.query("SELECT trade_id, price, shop_id FROM shop_trades").all(),
  ).toEqual([{ trade_id: 9, price: 31, shop_id: 7 }]);
});

test("only a catalog trade is refused a shop, and any trade may lack one", () => {
  const trade = {
    tradeId: 9,
    occurredAt: FIRST,
    customerUuid: A,
    ownerUuid: null,
    direction: "buy",
    material: "BREAD",
    quantity: 4,
    price: 31,
  };
  expect(
    ShopTradeSchema.safeParse({ ...trade, source: "catalog", shopId: 7 })
      .success,
  ).toBe(false);
  expect(ShopTradeSchema.safeParse({ ...trade, source: "chest" }).success).toBe(
    true,
  );
});
