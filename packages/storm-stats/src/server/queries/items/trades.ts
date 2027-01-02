import type { Database } from "bun:sqlite";
import { sinceStatsStart } from "@shepherdjerred/storm-stats/server/next/rules/since-2026.ts";
import {
  addCalendarDays,
  toPacificDay,
} from "@shepherdjerred/storm-stats/server/time.ts";
import {
  TRADE_DAYS,
  type ItemTradesResponse,
} from "@shepherdjerred/storm-stats/shared/next/items.ts";

/**
 * What players traded between themselves, per item, over the last full days.
 * Only chest shops: sales to and from the server's own shops are not between
 * players.
 */
export function queryItemTrades(db: Database, now: Date): ItemTradesResponse {
  const today = toPacificDay(now);
  const first = addCalendarDays(today, -TRADE_DAYS);
  const rows = db
    .query<
      {
        occurred_at: string;
        material: string;
        quantity: number;
        price: number;
      },
      [string]
    >(
      `SELECT occurred_at, material, quantity, price FROM shop_trades
       WHERE source = 'chest' AND occurred_at >= ?
         AND ${sinceStatsStart("occurred_at")}`,
    )
    // A UTC day earlier than the first Pacific day, so none is missed.
    .all(addCalendarDays(first, -1));
  const items = new Map<
    string,
    { trades: number; quantity: number; crystals: number }
  >();
  for (const row of rows) {
    const day = toPacificDay(row.occurred_at);
    if (day < first || day >= today) continue;
    const item = row.material.toLowerCase().replace(/^minecraft:/u, "");
    const total = items.get(item) ?? { trades: 0, quantity: 0, crystals: 0 };
    total.trades += 1;
    total.quantity += row.quantity;
    total.crystals += row.price;
    items.set(item, total);
  }
  return {
    items: [...items]
      .map(([item, total]) => ({ item, ...total }))
      .toSorted((a, b) => a.item.localeCompare(b.item)),
  };
}
