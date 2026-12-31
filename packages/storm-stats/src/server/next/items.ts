import { queryItemTrades } from "@shepherdjerred/storm-stats/server/queries/items/trades.ts";
import { ITEMS_TRADES_API } from "@shepherdjerred/storm-stats/shared/next/items.ts";
import type { NextRead } from "./read.ts";

export const itemsReads: readonly NextRead[] = [
  {
    path: ITEMS_TRADES_API,
    read: ({ db, now }) => ({ status: 200, body: queryItemTrades(db, now) }),
  },
];
