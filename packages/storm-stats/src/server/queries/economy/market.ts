import type { Database } from "bun:sqlite";
import {
  PRICE_LINE_MIN_DAYS,
  ShopKindSchema,
  type EconomyMarketResponse,
  type ShopKind,
} from "@shepherdjerred/storm-stats/shared/next/economy.ts";
import { sinceStatsStart } from "@shepherdjerred/storm-stats/server/next/rules/since-2026.ts";
import {
  DAY_MS,
  toPacificDay,
} from "@shepherdjerred/storm-stats/server/time.ts";

const WINDOW_DAYS = 30;
const PRICE_LINES = 4;

type Trade = {
  occurred_at: string;
  source: string;
  direction: "buy" | "sell";
  material: string;
  quantity: number;
  price: number;
};

type Item = EconomyMarketResponse["items"][number];
type Price = EconomyMarketResponse["prices"][number];

/** One item bought at, or sold to, one kind of shop: its prices compare. */
type Series = {
  readonly kind: ShopKind;
  readonly direction: "buy" | "sell";
  trades: number;
  readonly days: Map<string, { quantity: number; price: number }>;
};

function addPrice(series: Map<string, Series>, trade: Trade): void {
  const key = `${trade.source} ${trade.direction}`;
  const entry = series.get(key) ?? {
    kind: ShopKindSchema.parse(trade.source),
    direction: trade.direction,
    trades: 0,
    days: new Map<string, { quantity: number; price: number }>(),
  };
  series.set(key, entry);
  entry.trades += 1;
  const day = toPacificDay(trade.occurred_at);
  const total = entry.days.get(day) ?? { quantity: 0, price: 0 };
  entry.days.set(day, {
    quantity: total.quantity + trade.quantity,
    price: total.price + trade.price,
  });
}

/** The item's series with the most days, if that is enough for a line. */
function priceLine(
  material: string,
  series: ReadonlyMap<string, Series>,
): Price | null {
  const [best] = [...series.values()].toSorted(
    (a, b) => b.days.size - a.days.size || b.trades - a.trades,
  );
  if (best === undefined || best.days.size < PRICE_LINE_MIN_DAYS) return null;
  return {
    material,
    kind: best.kind,
    direction: best.direction,
    days: [...best.days]
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([day, total]) => ({ day, price: total.price / total.quantity })),
  };
}

function chestShops(db: Database): number | null {
  return (
    db
      .query<{ active_chest_shops: number }, []>(
        "SELECT active_chest_shops FROM shop_market_state WHERE id = 1",
      )
      .get()?.active_chest_shops ?? null
  );
}

/** Shop trades of the last 30 days: by kind of shop, by item, and prices. */
export function loadEconomyMarket(
  db: Database,
  now: Date,
): EconomyMarketResponse {
  const trades = db
    .query<Trade, [string, string]>(
      `SELECT occurred_at, source, direction, material, quantity, price
       FROM shop_trades
       WHERE ${sinceStatsStart("occurred_at")}
         AND occurred_at >= ? AND occurred_at <= ?`,
    )
    .all(
      new Date(now.getTime() - WINDOW_DAYS * DAY_MS).toISOString(),
      now.toISOString(),
    );
  const kinds = new Map<ShopKind, { trades: number; crystals: number }>();
  const items = new Map<string, Item>();
  const prices = new Map<string, Map<string, Series>>();
  for (const trade of trades) {
    const kind = ShopKindSchema.parse(trade.source);
    const total = kinds.get(kind) ?? { trades: 0, crystals: 0 };
    kinds.set(kind, {
      trades: total.trades + 1,
      crystals: total.crystals + trade.price,
    });
    const material = trade.material.toLowerCase().replace(/^minecraft:/u, "");
    const item = items.get(material) ?? {
      material,
      trades: 0,
      bought: 0,
      sold: 0,
      quantity: 0,
      crystals: 0,
    };
    items.set(material, {
      material,
      trades: item.trades + 1,
      bought: item.bought + (trade.direction === "buy" ? 1 : 0),
      sold: item.sold + (trade.direction === "sell" ? 1 : 0),
      quantity: item.quantity + trade.quantity,
      crystals: item.crystals + trade.price,
    });
    const series = prices.get(material) ?? new Map<string, Series>();
    prices.set(material, series);
    addPrice(series, trade);
  }
  const listed = [...items.values()].toSorted(
    (a, b) => b.crystals - a.crystals || a.material.localeCompare(b.material),
  );
  return {
    windowDays: WINDOW_DAYS,
    chestShops: chestShops(db),
    trades: trades.length,
    kinds: [...kinds]
      .map(([kind, total]) => ({ kind, ...total }))
      .toSorted((a, b) => b.crystals - a.crystals),
    items: listed,
    prices: listed
      .toSorted((a, b) => b.trades - a.trades)
      .flatMap(({ material }) => {
        const line = priceLine(material, prices.get(material) ?? new Map());
        return line === null ? [] : [line];
      })
      .slice(0, PRICE_LINES),
  };
}
