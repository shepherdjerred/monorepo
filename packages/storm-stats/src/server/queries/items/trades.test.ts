import { Hono } from "hono";
import { afterAll, describe, expect, test } from "vitest";
import { registerNextReads } from "@shepherdjerred/storm-stats/server/next/reads.ts";
import { StormStatsStore } from "@shepherdjerred/storm-stats/server/store.ts";
import {
  ITEMS_TRADES_API,
  ItemTradesResponseSchema,
} from "@shepherdjerred/storm-stats/shared/next/items.ts";

const store = StormStatsStore.open(":memory:");
const app = new Hono();
registerNextReads(app, {
  store,
  // Dec 31, 4 AM Pacific.
  now: () => new Date("2026-12-31T12:00:00Z"),
  viewer: "public",
  enabled: () => Promise.resolve(true),
});

let trades = 0;
function trade(
  at: string,
  {
    source = "chest",
    material = "OAK_LOG",
    quantity = 8,
    price = 4,
  }: {
    readonly source?: "chest" | "admin" | "catalog";
    readonly material?: string;
    readonly quantity?: number;
    readonly price?: number;
  } = {},
) {
  trades += 1;
  store.read((db) => {
    db.query(
      `INSERT INTO shop_trades
       (trade_id, occurred_at, source, direction, material, quantity, price)
       VALUES (?, ?, ?, 'buy', ?, ?, ?)`,
    ).run(trades, at, source, material, quantity, price);
  });
}

afterAll(() => {
  store.close();
});

describe("trades between players", () => {
  test("totals chest shops over the last 30 full Pacific days", async () => {
    // The first and last Pacific days inside the window.
    trade("2026-12-01T08:00:00.000Z");
    trade("2026-12-31T07:59:00.000Z", { material: "minecraft:oak_log" });
    // A day too early, and today.
    trade("2026-12-01T07:59:00.000Z", { price: 999 });
    trade("2026-12-31T08:00:00.000Z", { price: 999 });
    // The server's own shops.
    trade("2026-12-15T20:00:00.000Z", { source: "catalog", price: 999 });
    trade("2026-12-15T20:00:00.000Z", { source: "admin", price: 999 });
    const response = await app.request(ITEMS_TRADES_API);
    expect(response.status).toBe(200);
    expect(ItemTradesResponseSchema.parse(await response.json())).toEqual({
      items: [{ item: "oak_log", trades: 2, quantity: 16, crystals: 8 }],
    });
  });
});
