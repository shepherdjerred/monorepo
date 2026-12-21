import type { Database } from "bun:sqlite";
import type { SeasonalOverviewResponse } from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import {
  parseSeasonalActiveEventsJson,
  parseSeasonalUpcomingEventsJson,
  type SeasonalStateRow,
} from "@shepherdjerred/storm-stats/server/schema-domains.ts";
import { loadSkinHashLookup } from "./skin-hashes.ts";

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
          leaders: activity.leaders.map((leader) => ({
            ...leader,
            skinHash: skinHashOf(leader.uuid),
          })),
        })),
      })),
      upcomingEvents,
    },
  };
}
