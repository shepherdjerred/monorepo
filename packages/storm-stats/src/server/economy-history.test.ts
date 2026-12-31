import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { ensureInsightSchema } from "@shepherdjerred/storm-stats/server/ingest/insights.ts";
import { loadEconomyHistory, publicFlows } from "./queries/economy-history.ts";

const NOW = "2026-12-26T12:00:00.000Z";
const PREV = "2026-11-12T12:00:00.000Z";
const CURRENT = "2026-12-15T12:00:00.000Z";

describe("economy history", () => {
  let db: Database;
  beforeEach(() => {
    db = new Database(":memory:");
    ensureInsightSchema(db);
  });
  afterEach(() => {
    db.close();
  });

  test("matches the prior basket by source, direction and item at unit prices", () => {
    expect(loadEconomyHistory(db, NOW)).toMatchObject({
      priceIndex: null,
      tradeStart: null,
      sources: [],
      wealth: [],
    });
    const insert = db.query(
      `INSERT INTO shop_trades
       (trade_id, occurred_at, source, direction, material, quantity, price)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    insert.run(1, PREV, "chest", "buy", "BREAD", 4, 20);
    insert.run(2, PREV, "chest", "sell", "BREAD", 4, 12);
    insert.run(3, PREV, "chest", "buy", "DIRT", 2, 4);
    insert.run(4, CURRENT, "chest", "buy", "BREAD", 1, 6);
    insert.run(5, CURRENT, "chest", "buy", "BREAD", 3, 22);
    insert.run(6, CURRENT, "chest", "buy", "DIRT", 20, 20);
    insert.run(7, CURRENT, "catalog", "buy", "BREAD", 2, 40);
    expect(loadEconomyHistory(db, NOW)).toMatchObject({
      priceIndex: 125,
      matchedItems: 2,
      previousItems: 3,
      currentItems: 3,
      sources: [
        { source: "chest", trades: 3, units: 24, volume: 48 },
        { source: "catalog", trades: 1, units: 2, volume: 40 },
      ],
    });
  });

  test("distinguishes a zero total from missing distribution data", () => {
    const insert = db.query(
      "INSERT INTO daily_crystal_balances VALUES (?, ?, ?, ?)",
    );
    for (const [index, value] of [1, 2, 3, 4].entries()) {
      insert.run(String(index), "2026-12-15", CURRENT, value);
    }
    insert.run("1", "2026-11-12", PREV, 0);
    expect(loadEconomyHistory(db, NOW).wealth).toEqual([
      { day: "2026-12-15", players: 4, median: 2.5, p90: 4, topShare: 40 },
      { day: "2026-11-12", players: 1, median: 0, p90: 0, topShare: null },
    ]);
  });

  test("never exposes typed ledger strings or private parameters", () => {
    const row = { day: "2026-12-12", inflows: 10, outflows: 7, net: 3 };
    expect(
      publicFlows([
        { ...row, reason: "quest:private text" },
        { ...row, reason: "quest_reward" },
        { ...row, reason: "PrivatePlayer" },
      ]),
    ).toEqual([
      { ...row, reason: "quests", inflows: 20, outflows: 14, net: 6 },
      { ...row, reason: "other" },
    ]);
  });
});
