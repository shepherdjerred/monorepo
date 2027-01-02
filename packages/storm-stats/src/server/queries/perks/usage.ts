import type { Database } from "bun:sqlite";
import { sinceStatsStart } from "@shepherdjerred/storm-stats/server/next/rules/since-2026.ts";
import { DAY_MS } from "@shepherdjerred/storm-stats/server/time.ts";
import {
  PerkUsageResponseSchema,
  type PerkUsageResponse,
} from "@shepherdjerred/storm-stats/shared/next/perks/tracks-api.ts";

const SHOP_DAYS = 30;

export function loadPerkUsage(db: Database, now: Date): PerkUsageResponse {
  const shops = db
    .query<{ trades: number; crystals: number }, [string, string]>(
      `SELECT COUNT(*) AS trades, COALESCE(SUM(price), 0) AS crystals
       FROM shop_trades WHERE source = 'chest'
       AND ${sinceStatsStart("occurred_at")} AND occurred_at >= ? AND occurred_at <= ?`,
    )
    .get(
      new Date(now.getTime() - SHOP_DAYS * DAY_MS).toISOString(),
      now.toISOString(),
    );
  // Towns without land are the imported ones from older maps.
  const towns = db
    .query<{ claims: number }, []>(
      "SELECT claims FROM towns_directory WHERE claims > 0",
    )
    .all();
  return PerkUsageResponseSchema.parse({
    shops,
    land: {
      towns: towns.length,
      claimed: towns.reduce((sum, { claims }) => sum + claims, 0),
    },
  });
}
