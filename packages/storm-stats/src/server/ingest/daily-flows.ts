import type { Database } from "bun:sqlite";
import type { EconomySummarySnapshot } from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import { DAY_MS } from "@shepherdjerred/storm-stats/server/time.ts";

/** How many UTC days a snapshot's totals cover, ending on the day it was taken. */
const FLOW_WINDOW_DAYS = 30;

/**
 * A snapshot has every total in its window, so it replaces all of it: the game
 * may group them differently than before, and old rows would count twice. A day
 * with no row, even the window's first, had its payments removed. An older
 * snapshot only fills days nothing is known about.
 */
export function storeDailyFlows(
  db: Database,
  capturedAt: string,
  flows: EconomySummarySnapshot["dailyFlows"],
  isLatest: boolean,
): void {
  // No totals at all means the game couldn't read them.
  if (flows.length === 0) {
    return;
  }
  const windowStart = new Date(
    Date.parse(capturedAt) - (FLOW_WINDOW_DAYS - 1) * DAY_MS,
  );
  const days = [
    windowStart.toISOString().slice(0, 10),
    new Date(capturedAt).toISOString().slice(0, 10),
    ...flows.map((flow) => flow.day),
  ].toSorted();
  const [first = ""] = days;
  const last = days.at(-1) ?? "";
  if (isLatest) {
    db.query("DELETE FROM economy_daily_flows WHERE day BETWEEN ? AND ?").run(
      first,
      last,
    );
  }
  const known = new Set(
    db
      .query<{ day: string }, [string, string]>(
        "SELECT DISTINCT day FROM economy_daily_flows WHERE day BETWEEN ? AND ?",
      )
      .all(first, last)
      .map((row) => row.day),
  );
  const add = db.query(
    `INSERT INTO economy_daily_flows (day, reason, inflows, outflows, net)
     VALUES (?, ?, ?, ?, ?)`,
  );
  for (const flow of flows) {
    if (!known.has(flow.day)) {
      add.run(flow.day, flow.reason, flow.inflows, flow.outflows, flow.net);
    }
  }
}
