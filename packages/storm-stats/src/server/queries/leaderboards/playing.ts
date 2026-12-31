import type { Database } from "bun:sqlite";
import { loadAllPlayerActivityScores } from "@shepherdjerred/storm-stats/server/player-activity.ts";
import { sinceStatsStart } from "@shepherdjerred/storm-stats/server/next/rules/since-2026.ts";
import type { Entry } from "./entry.ts";

const HOUR_MS = 3_600_000;

/** Ranked by time actually playing; time away only counts as connected. */
export function playtime(db: Database, now: Date): Entry[] {
  const activity = loadAllPlayerActivityScores(db, now.toISOString());
  return db
    .query<
      {
        uuid: string;
        name: string;
        active_ms: number;
        connected_ms: number;
        sessions: number;
      },
      []
    >(
      `SELECT p.uuid, p.name, SUM(i.active_ms) AS active_ms,
              SUM(i.connected_ms) AS connected_ms,
              (SELECT COUNT(*) FROM sessions AS s WHERE s.player_uuid = p.uuid
                AND ${sinceStatsStart("s.started_at")}) AS sessions
       FROM session_intervals AS i
       JOIN players AS p ON p.uuid = i.player_uuid
       WHERE ${sinceStatsStart("i.pacific_day")}
       GROUP BY p.uuid`,
    )
    .all()
    .map((row) => ({
      uuid: row.uuid,
      name: row.name,
      value: row.active_ms / HOUR_MS,
      details: {
        connected: row.connected_ms / HOUR_MS,
        sessions: row.sessions,
        activity: activity.get(row.uuid)?.activityIndex ?? 0,
      },
    }));
}
