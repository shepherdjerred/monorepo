import type { Database } from "bun:sqlite";
import type { OverviewWeekResponse } from "@shepherdjerred/storm-stats/shared/next/overview.ts";
import { countedPlayers } from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import {
  msToHours,
  toPacificDay,
} from "@shepherdjerred/storm-stats/server/time.ts";
import { fullDays } from "./days.ts";

const DAYS = 7;

/**
 * Server-wide totals, so everyone counts, named or not. Hours are active time,
 * as on the Players page.
 */
export function loadOverviewWeek(
  db: Database,
  now: Date,
): OverviewWeekResponse {
  const { first, last } = fullDays(now, DAYS);
  const rows = countedPlayers(
    db
      .query<
        { uuid: string; active_ms: number; first_seen_at: string },
        [string, string]
      >(
        `SELECT i.player_uuid AS uuid, SUM(i.active_ms) AS active_ms,
                p.first_seen_at
         FROM session_intervals AS i JOIN players AS p ON p.uuid = i.player_uuid
         WHERE i.pacific_day BETWEEN ? AND ?
         GROUP BY i.player_uuid`,
      )
      .all(first, last),
  );
  return {
    players: rows.length,
    newPlayers: rows.filter((row) => toPacificDay(row.first_seen_at) >= first)
      .length,
    hours: Math.round(
      msToHours(rows.reduce((sum, row) => sum + row.active_ms, 0)),
    ),
  };
}
