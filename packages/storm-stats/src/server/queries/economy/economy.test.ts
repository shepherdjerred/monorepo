import type { Database } from "bun:sqlite";
import { expect, test } from "vitest";
import {
  ECONOMY_FLOWS_API_PATH,
  ECONOMY_MARKET_API_PATH,
  ECONOMY_WEALTH_API_PATH,
  EconomyFlowsResponseSchema,
  EconomyMarketResponseSchema,
  EconomyWealthResponseSchema,
} from "@shepherdjerred/storm-stats/shared/next/economy.ts";
import { OWNER_PLAYER_UUID } from "@shepherdjerred/storm-stats/server/hygiene.ts";
import {
  openSeededTestApps,
  requestJson,
} from "@shepherdjerred/storm-stats/server/test-harness.ts";
import { economyCategory } from "./categories.ts";

const NOW = new Date("2026-12-31T12:00:00Z");

async function answer(path: string, fill: (db: Database) => void) {
  const { store, publicApp, setRedesignEnabled } = openSeededTestApps(NOW);
  setRedesignEnabled(true);
  store.read(fill);
  const body = await requestJson(publicApp, path);
  store.close();
  return body;
}

test("the range runs to yesterday even when the last days were quiet", async () => {
  const body = EconomyFlowsResponseSchema.parse(
    await answer(ECONOMY_FLOWS_API_PATH, (db) => {
      db.run("DELETE FROM economy_daily_flows");
      db.run(
        "INSERT INTO economy_daily_flows VALUES ('2026-12-20', 'quest:a', 5, 0, 5)",
      );
    }),
  );
  expect(body.days).toEqual({ first: "2026-12-20", last: "2026-12-30" });
});

test.each([
  ["starting-balance", "gifts"],
  ["Skill milestone: mining:10", "skills"],
  ["eco-give by Sample", "staff"],
  ["eco-take by Sample", "staff"],
  ["eco-set by Sample", "staff"],
  ["quest:sample-quest", "quests"],
  ["seasonal winter sample-reward", "events"],
  ["seasonal shop crystal exchange", "events"],
  ["shop:7:buy", "shops"],
  ["shop:7:buy:tax", "shops"],
  ["shop:catalog:sample:entry", "shops"],
  ["shop:create:7", "shops"],
  ["refund:shop:7:buy", "shops"],
  ["arena:sample:wave10", "arena"],
  ["rwf:00000000-0000-4000-8000-000000000001:WIN", "snd"],
  ["track:sample:2", "tracks"],
  ["track-refund:sample:2", "tracks"],
  ["teleport:home", "teleports"],
  ["teleport:refund:rtp", "teleports"],
  ["rtp refund", "teleports"],
  ["plot:sample-parcel:week", "plot-rent"],
  ["town:outpost:sample:world:1", "town-fees"],
  ["lock:12", "locks"],
  ["economy:crystal-rebalance", "rebalance"],
  ["pay", "misc"],
  ["something new", "misc"],
])("the reason %s is %s", (reason, category) => {
  expect(economyCategory(reason)).toBe(category);
});

test("flows add up by day and category, without today or earlier years", async () => {
  const body = EconomyFlowsResponseSchema.parse(
    await answer(ECONOMY_FLOWS_API_PATH, (db) => {
      db.run("DELETE FROM economy_daily_flows");
      for (const [day, reason, inflows, outflows] of [
        ["2025-12-31", "quest:old", 900, 0],
        ["2026-12-29", "quest:a", 10, 0],
        ["2026-12-29", "quest:b", 5, 2],
        ["2026-12-30", "teleport:home", 0, 7],
        ["2026-12-30", "brand new reason", 0, 3],
        ["2026-12-31", "quest:a", 99, 0],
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
  expect(body.days).toEqual({ first: "2026-12-29", last: "2026-12-30" });
  expect(body.flows).toEqual([
    { day: "2026-12-29", category: "quests", earned: 15, spent: 2 },
    { day: "2026-12-30", category: "misc", earned: 0, spent: 3 },
    { day: "2026-12-30", category: "teleports", earned: 0, spent: 7 },
  ]);
});

const uuid = (n: number) =>
  `57040000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** A player, with a session on `playedAt` unless that is null. */
function addPlayer(
  db: Database,
  player: {
    readonly id: string;
    readonly name: string;
    readonly crystals: number;
    readonly town?: string;
    readonly camp?: string;
    readonly playedAt?: string | null;
  },
): void {
  const { id, name, crystals, town, camp } = player;
  const now = NOW.toISOString();
  db.run(
    `INSERT OR REPLACE INTO players (uuid, name, name_lower, first_seen_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?)`,
    [id, name, name.toLowerCase(), now, now],
  );
  const kind =
    town === undefined ? (camp === undefined ? null : "camp") : "town";
  db.run(
    `INSERT OR REPLACE INTO player_gameplay
       (player_uuid, player_name, captured_at, crystals, town_name, town_kind)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [id, name, now, crystals, town ?? camp ?? null, kind],
  );
  db.run("DELETE FROM sessions WHERE player_uuid = ?", [id]);
  const playedAt =
    player.playedAt === undefined
      ? "2026-12-01T20:00:00.000Z"
      : player.playedAt;
  if (playedAt !== null)
    db.run(
      `INSERT INTO sessions (session_id, player_uuid, player_name, started_at, ongoing)
       VALUES (?, ?, ?, ?, 0)`,
      [`session-${id}`, id, name, playedAt],
    );
}

test("wealth ranks named people who have played, and counts every crystal", async () => {
  const body = EconomyWealthResponseSchema.parse(
    await answer(ECONOMY_WEALTH_API_PATH, (db) => {
      db.run("DELETE FROM player_gameplay");
      const town = "Sampleton";
      for (const player of [
        { id: uuid(1), name: "Alice", crystals: 500, town },
        { id: uuid(2), name: "Unknown player", crystals: 300, town },
        { id: uuid(3), name: "Bob", crystals: 200, camp: "Camp Sample" },
        ...Array.from({ length: 31 }, (_, index) => ({
          id: uuid(index + 4),
          name: `Player${String(index + 4)}`,
          crystals: 10,
        })),
        { id: OWNER_PLAYER_UUID, name: "Owner", crystals: 10_000, town },
        // Richer than most, but not seen playing since records began.
        { id: uuid(90), name: "Gone", crystals: 4000, town, playedAt: null },
        {
          id: uuid(91),
          name: "Older",
          crystals: 1000,
          town: "Oldtown",
          playedAt: "2026-11-24T20:00:00.000Z",
        },
      ])
        addPlayer(db, player);
    }),
  );
  expect(body.held).toBe(6310);
  expect(body.shares).toEqual({
    richest: 500,
    secondToTenth: 280,
    eleventhToThirtieth: 200,
    everyoneElse: 330,
    away: 5000,
  });
  expect(body.players.map((player) => player.name).slice(0, 2)).toEqual([
    "Alice",
    "Bob",
  ]);
  expect(body.players).toHaveLength(10);
  expect(body.towns).toEqual([{ name: "Sampleton", crystals: 800 }]);
  expect(body.homes).toEqual({ town: 1, camp: 1, none: 28 });
});

test("the market totals 30 days and draws only items with enough days", async () => {
  const body = EconomyMarketResponseSchema.parse(
    await answer(ECONOMY_MARKET_API_PATH, (db) => {
      db.run("DELETE FROM shop_trades");
      db.run("DELETE FROM shop_market_state");
      let id = 0;
      const trade = (
        day: string,
        source: string,
        sold: {
          readonly material: string;
          readonly quantity: number;
          readonly price: number;
        },
      ) => {
        id += 1;
        db.run(
          `INSERT INTO shop_trades
          (trade_id, occurred_at, source, direction, material, quantity, price)
          VALUES (?, ?, ?, 'buy', ?, ?, ?)`,
          [
            id,
            `${day}T20:00:00.000Z`,
            source,
            sold.material,
            sold.quantity,
            sold.price,
          ],
        );
      };
      for (const n of [20, 21, 22, 23, 24])
        trade(`2026-12-${String(n)}`, "catalog", {
          material: "diamond",
          quantity: 2,
          price: n * 2,
        });
      // Another kind of shop's price is left out of the line.
      trade("2026-12-24", "chest", {
        material: "diamond",
        quantity: 1,
        price: 500,
      });
      const potatoes = { material: "potato", quantity: 8, price: 4 };
      for (const n of [20, 21, 22, 23])
        trade(`2026-12-${String(n)}`, "admin", {
          ...potatoes,
          material: "minecraft:potato",
        });
      trade("2026-11-01", "admin", potatoes);
    }),
  );
  expect(body.chestShops).toBeNull();
  expect(body.trades).toBe(10);
  expect(body.kinds).toEqual([
    { kind: "chest", trades: 1, crystals: 500 },
    { kind: "catalog", trades: 5, crystals: 220 },
    { kind: "admin", trades: 4, crystals: 16 },
  ]);
  expect(body.items[1]).toEqual({
    material: "potato",
    trades: 4,
    bought: 4,
    sold: 0,
    quantity: 32,
    crystals: 16,
  });
  expect(body.prices).toEqual([
    {
      material: "diamond",
      kind: "catalog",
      direction: "buy",
      days: [20, 21, 22, 23, 24].map((n) => ({
        day: `2026-12-${String(n)}`,
        price: n,
      })),
    },
  ]);
});
