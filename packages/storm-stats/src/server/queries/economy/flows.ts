import type { Database } from "bun:sqlite";
import type {
  EconomyCategory,
  EconomyFlowsResponse,
} from "@shepherdjerred/storm-stats/shared/next/economy.ts";
import { addCalendarDays } from "@shepherdjerred/storm-stats/server/time.ts";
import { sinceStatsStart } from "@shepherdjerred/storm-stats/server/next/rules/since-2026.ts";
import { economyCategory } from "./categories.ts";

/**
 * Crystals earned and spent on each whole day, by category. The plugin counts
 * only payments to or from the server, so players paying each other or their
 * town are in neither. Its days are UTC days, and today's isn't over.
 */
export function loadEconomyFlows(
  db: Database,
  now: Date,
): EconomyFlowsResponse {
  const today = now.toISOString().slice(0, 10);
  const rows = db
    .query<
      { day: string; reason: string; inflows: number; outflows: number },
      [string]
    >(
      `SELECT day, reason, inflows, outflows FROM economy_daily_flows
       WHERE ${sinceStatsStart("day")} AND day < ?
       ORDER BY day, reason`,
    )
    .all(today);
  const totals = new Map<string, EconomyFlowsResponse["flows"][number]>();
  for (const row of rows) {
    const category: EconomyCategory = economyCategory(row.reason);
    const key = `${row.day} ${category}`;
    const total = totals.get(key);
    totals.set(key, {
      day: row.day,
      category,
      earned: (total?.earned ?? 0) + row.inflows,
      spent: (total?.spent ?? 0) + row.outflows,
    });
  }
  const first = rows[0]?.day;
  return {
    // Through yesterday even when nothing moved, so "last 14 days" means that.
    days:
      first === undefined ? null : { first, last: addCalendarDays(today, -1) },
    flows: [...totals.values()],
  };
}
