import type { Database } from "bun:sqlite";
import type { PlayerGameplaySnapshot } from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import {
  excluded,
  observe,
} from "@shepherdjerred/storm-stats/server/ingest/insights.ts";
import { toPacificDay } from "@shepherdjerred/storm-stats/server/time.ts";
import { wasReset } from "./player-reset.ts";

const COVERAGE = {
  daily_skill_levels: "skill_levels",
  daily_mining: "mining",
} as const;

export type DailyValues = {
  readonly playerUuid: string;
  readonly capturedAt: string;
  readonly values: Readonly<Record<string, number>>;
};

/**
 * Keeps the last values of each Pacific day, but only when they differ from the
 * row before. An unchanged value still advances its own day's time, so a late
 * observation can't replace it.
 */
export function recordDaily(
  db: Database,
  table: keyof typeof COVERAGE,
  { playerUuid, capturedAt, values }: DailyValues,
): void {
  if (excluded(playerUuid) || wasReset(db, playerUuid, capturedAt)) {
    return;
  }
  observe(db, COVERAGE[table], capturedAt);
  const day = toPacificDay(capturedAt);
  const json = JSON.stringify(
    Object.fromEntries(
      Object.entries(values).toSorted(([a], [b]) => (a < b ? -1 : 1)),
    ),
  );
  const latest = db
    .query<{ day: string; values_json: string }, [string, string]>(
      `SELECT day, values_json FROM ${table}
       WHERE player_uuid = ? AND day <= ? ORDER BY day DESC LIMIT 1`,
    )
    .get(playerUuid, day);
  if (latest?.values_json === json) {
    if (latest.day === day) {
      db.query(
        `UPDATE ${table} SET captured_at = ?
         WHERE player_uuid = ? AND day = ? AND captured_at < ?`,
      ).run(capturedAt, playerUuid, day, capturedAt);
    }
    return;
  }
  db.query(
    `INSERT INTO ${table} (player_uuid, day, captured_at, values_json)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(player_uuid, day) DO UPDATE SET
       captured_at = excluded.captured_at, values_json = excluded.values_json
     WHERE excluded.captured_at > captured_at`,
  ).run(playerUuid, day, capturedAt, json);
}

/**
 * Player snapshots already carry every skill level, so daily levels need no
 * event of their own. An empty map means the game could not read them.
 */
export function recordSkillLevels(
  db: Database,
  snap: PlayerGameplaySnapshot,
): void {
  if (Object.keys(snap.skills).length === 0) {
    return;
  }
  recordDaily(db, "daily_skill_levels", {
    playerUuid: snap.playerUuid,
    capturedAt: snap.capturedAt,
    values: snap.skills,
  });
}
