import type { Database } from "bun:sqlite";
import { afterAll, beforeAll, expect, test } from "vitest";
import { StormStatsStore } from "@shepherdjerred/storm-stats/server/store.ts";
import { loadEconomyShops } from "./shops.ts";

const NOW = new Date("2026-12-31T12:00:00Z");
const RECENT = "2026-12-20T20:00:00.000Z";
const id = (n: number) =>
  `70170000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const store = StormStatsStore.open(":memory:");
afterAll(() => {
  store.close();
});

function addPlayer(db: Database, n: number, name: string, playedAt: string) {
  db.run(
    `INSERT INTO players (uuid, name, name_lower, first_seen_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?)`,
    [id(n), name, name.toLowerCase(), playedAt, playedAt],
  );
  db.run(
    `INSERT INTO sessions (session_id, player_uuid, player_name, started_at,
       ended_at) VALUES (?, ?, ?, ?, ?)`,
    [`session-${String(n)}`, id(n), name, playedAt, playedAt],
  );
}

beforeAll(() => {
  store.read((db) => {
    addPlayer(db, 1, "Tester1", RECENT);
    addPlayer(db, 2, "Gone", "2026-03-01T20:00:00.000Z");
    addPlayer(db, 3, "another", RECENT);
    for (const [shop, kind, owner, name, buy] of [
      [1, "player", 1, "Tester1", 30],
      [2, "player", 2, "Gone", 5],
      [3, "player", 9, "Unknown", 5],
      [4, "admin", null, "Admin Shop", 1],
      [5, "town", null, "Nowhere", 1],
      [6, "player", 1, "Tester1", 20],
      [7, "player", 3, "another", 40],
    ] as const)
      db.run(
        `INSERT INTO shop_listings (shop_id, owner_kind, owner_uuid,
           owner_name, material, special, quantity, buy_price, sell_price,
           stock) VALUES (?, ?, ?, ?, 'minecraft:bread', 0, 1, ?, NULL, 3)`,
        [shop, kind, owner === null ? null : id(owner), name, buy],
      );
    for (const [trade, shop, at] of [
      [1, 1, RECENT],
      [2, 1, RECENT],
      [3, 2, RECENT],
      [4, 4, RECENT],
      [5, 6, "2026-10-01T20:00:00.000Z"],
      [6, 7, RECENT],
      [7, 7, RECENT],
    ] as const)
      db.run(
        `INSERT INTO shop_trades (trade_id, occurred_at, source, direction,
           material, quantity, price, shop_id)
         VALUES (?, ?, 'chest', 'buy', 'BREAD', 1, 7, ?)`,
        [trade, at, shop],
      );
  });
});

test("only shops with a listed owner, cheapest to buy from first", () => {
  const { listings, busiest } = store.read((db) => loadEconomyShops(db, NOW));
  expect(listings.map(({ shopId }) => shopId)).toEqual([6, 1, 7]);
  // Shop 6 traded before the window; the others' owners aren't listed.
  expect(
    busiest.map(({ shopId, trades, crystals }) => [shopId, trades, crystals]),
  ).toEqual([
    // A tie goes to the owner's name.
    [7, 2, 14],
    [1, 2, 14],
  ]);
});
