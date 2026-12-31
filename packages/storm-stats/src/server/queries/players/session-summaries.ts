import type { Database } from "bun:sqlite";
import type {
  OnlinePlayerSummary,
  SessionSummary,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import { ANALYTICS_EXCLUDED_UUIDS_SQL_LIST } from "@shepherdjerred/storm-stats/server/hygiene.ts";
import { loadPrimaryWorldAndModeForSessions } from "@shepherdjerred/storm-stats/server/player-activity.ts";
import { loadSkinHashLookup } from "@shepherdjerred/storm-stats/server/queries/skin-hashes.ts";
import type { SessionRow } from "@shepherdjerred/storm-stats/server/schema.ts";

type OnlineRoster = ReadonlyMap<string, OnlinePlayerSummary>;

/** A missed disconnect must not pin an orphaned session above recent visits. */
export function recentSessionSummaries(
  db: Database,
  roster: OnlineRoster,
  playerUuid?: string,
  /** The current site shows 20 sessions, or 25 of one player's. */
  limit = playerUuid === undefined ? 20 : 25,
): SessionSummary[] {
  const scope =
    playerUuid === undefined
      ? `player_uuid NOT IN (${ANALYTICS_EXCLUDED_UUIDS_SQL_LIST})`
      : "player_uuid = ?";
  const live = [...roster.values()].map(
    (entry) => entry.uuid + "/" + entry.sessionStartedAt,
  );
  const rows = db
    .query<SessionRow, (string | number)[]>(
      `SELECT * FROM sessions WHERE ${scope}
     ORDER BY CASE WHEN ongoing = 1 AND player_uuid || '/' || started_at
              IN (SELECT value FROM json_each(?)) THEN 1 ELSE 0 END DESC,
              COALESCE(ended_at, started_at) DESC, started_at DESC, session_id ASC
     LIMIT ?`,
    )
    .all(
      ...(playerUuid === undefined ? [] : [playerUuid]),
      JSON.stringify(live),
      limit,
    );
  return toSessionSummaries(db, rows, roster);
}

export function toSessionSummaries(
  db: Database,
  rows: readonly SessionRow[],
  roster: OnlineRoster,
): SessionSummary[] {
  const ids = rows.map((r) => r.session_id);
  const { worldBySession, modeBySession } = loadPrimaryWorldAndModeForSessions(
    db,
    ids,
  );
  const skinHashOf = loadSkinHashLookup(db);
  return rows.map((row) => ({
    sessionId: row.session_id,
    playerUuid: row.player_uuid,
    playerName: row.player_name,
    skinHash: skinHashOf(row.player_uuid),
    startedAt: row.started_at,
    endedAt: row.ended_at,
    ongoing:
      row.ongoing === 1 &&
      roster.get(row.player_uuid)?.sessionStartedAt === row.started_at,
    connectedMs: row.connected_ms,
    activeMs: row.active_ms,
    primaryWorld: worldBySession.get(row.session_id) ?? "world",
    primaryMode: modeBySession.get(row.session_id) ?? "survival",
    platform: row.platform,
    pvpKills: row.pvp_kills,
    mobKills: row.mob_kills,
    deaths: row.deaths,
  }));
}
