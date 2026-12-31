import {
  ECONOMY_FLOWS_API_PATH,
  ECONOMY_MARKET_API_PATH,
  ECONOMY_WEALTH_API_PATH,
} from "@shepherdjerred/storm-stats/shared/next/economy.ts";
import { ECONOMY_SHOPS_API_PATH } from "@shepherdjerred/storm-stats/shared/next/economy-shops.ts";
import { loadEconomyShops } from "@shepherdjerred/storm-stats/server/queries/economy/shops.ts";
import { loadEconomyFlows } from "@shepherdjerred/storm-stats/server/queries/economy/flows.ts";
import { loadEconomyMarket } from "@shepherdjerred/storm-stats/server/queries/economy/market.ts";
import { loadEconomyWealth } from "@shepherdjerred/storm-stats/server/queries/economy/wealth.ts";
import type { NextRead } from "./read.ts";

export const economyReads: readonly NextRead[] = [
  {
    path: ECONOMY_FLOWS_API_PATH,
    read: ({ db, now }) => ({ status: 200, body: loadEconomyFlows(db, now) }),
  },
  {
    path: ECONOMY_WEALTH_API_PATH,
    read: ({ db }) => ({ status: 200, body: loadEconomyWealth(db) }),
  },
  {
    path: ECONOMY_MARKET_API_PATH,
    read: ({ db, now }) => ({ status: 200, body: loadEconomyMarket(db, now) }),
  },
  {
    path: ECONOMY_SHOPS_API_PATH,
    read: ({ db, now }) => ({ status: 200, body: loadEconomyShops(db, now) }),
  },
];
