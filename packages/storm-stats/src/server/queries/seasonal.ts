import type { Database } from "bun:sqlite";
import { hasPlayerName } from "@shepherdjerred/storm-stats/shared/player-name.ts";
import type { SeasonalOverviewResponse } from "@shepherdjerred/storm-stats/shared/seasonal-contracts.ts";
import {
  parseSeasonalActiveEventsJson,
  parseSeasonalUpcomingEventsJson,
  type SeasonalStateRow,
} from "@shepherdjerred/storm-stats/server/schema-domains.ts";
import { loadSkinHashLookup } from "./skin-hashes.ts";

const SEASONAL_STATE_DDL = `
CREATE TABLE IF NOT EXISTS seasonal_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  captured_at TEXT NOT NULL,
  time_zone TEXT NOT NULL,
  active_events_json TEXT NOT NULL DEFAULT '[]',
  upcoming_events_json TEXT NOT NULL DEFAULT '[]'
);
`;

export function initializeSeasonalSchema(db: Database): void {
  db.run(SEASONAL_STATE_DDL);
}

export function querySeasonalOverview(
  db: Database,
  nowIso: string,
): SeasonalOverviewResponse {
  const row = db
    .query<SeasonalStateRow, []>("SELECT * FROM seasonal_state WHERE id = 1")
    .get();
  if (row === null) {
    return { generatedAt: nowIso, snapshot: null };
  }
  const skinHashOf = loadSkinHashLookup(db);
  const activeEvents = parseSeasonalActiveEventsJson(row.active_events_json);
  const upcomingEvents = parseSeasonalUpcomingEventsJson(
    row.upcoming_events_json,
  );
  return {
    generatedAt: nowIso,
    snapshot: {
      capturedAt: row.captured_at,
      timeZone: row.time_zone,
      activeEvents: activeEvents.map((event) => ({
        ...event,
        activities: event.activities.map((activity) => ({
          ...activity,
          leaders: activity.leaders
            .filter((leader) => hasPlayerName(leader.name))
            .map((leader) => ({
              ...leader,
              skinHash: skinHashOf(leader.uuid),
            })),
        })),
      })),
      upcomingEvents,
    },
  };
}
