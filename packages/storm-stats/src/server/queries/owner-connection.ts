import type { Database } from "bun:sqlite";
import { HEALTH_IMPACT_MINUTES } from "@shepherdjerred/storm-stats/shared/health-sample.ts";
import {
  MIN_COMPARISON_PLAYERS,
  OWNER_VISIT_LIMIT,
  type ConnectionVisit,
  type OwnerConnectionResponse,
} from "@shepherdjerred/storm-stats/shared/owner-connection.ts";
import { loadOwnerReportCode } from "@shepherdjerred/storm-stats/server/connection/reports.ts";
import { ANALYTICS_EXCLUDED_UUIDS_SQL_LIST } from "@shepherdjerred/storm-stats/server/hygiene.ts";
import { loadServerState } from "@shepherdjerred/storm-stats/server/player-activity.ts";
import type { SessionRow } from "@shepherdjerred/storm-stats/server/schema.ts";
import { MINUTE_MS } from "@shepherdjerred/storm-stats/server/time.ts";

type VisitRow = Pick<
  SessionRow,
  | "session_id"
  | "player_uuid"
  | "started_at"
  | "ended_at"
  | "connected_ms"
  | "platform"
  | "ongoing"
  | "end_reason"
>;

function visitOutcome(
  row: VisitRow,
  liveStart?: string,
): ConnectionVisit["outcome"] {
  if (row.ended_at === null) {
    return row.ongoing === 1 && row.started_at === liveStart
      ? "ongoing"
      : "unknown";
  }
  switch (row.end_reason) {
    case "disconnect":
    case "timeout":
      return row.end_reason;
    case "shutdown":
    case "interrupted":
      return "shutdown";
    case null:
      return "unknown";
    default:
      return "other";
  }
}

function savedReadings(db: Database, row: VisitRow, nowIso: string) {
  // Order by the recorded interval, even if ingestion was delayed. Preserve
  // zero readings here but never use them as latency measurements below.
  const readings = db
    .query<{ recordedAt: string; pingMs: number }, string[]>(
      `SELECT ended_at AS recordedAt, ping_ms AS pingMs
     FROM session_intervals WHERE session_id = ? AND player_uuid = ?
       AND started_at >= ? AND ended_at <= ? AND ended_at > started_at
       AND connected_ms > 0 AND ping_ms IS NOT NULL
     ORDER BY ended_at, started_at, event_id`,
    )
    .all(
      row.session_id,
      row.player_uuid,
      row.started_at,
      row.ended_at ?? nowIso,
    );
  return {
    recordedCount: readings.length,
    firstReading: readings.at(0) ?? null,
    lastReading: readings.at(-1) ?? null,
  };
}

type PlayerMedian = { uuid: string; median: number; timedOut: number };

function comparison(db: Database, row: VisitRow, at: string | null) {
  if (at === null)
    return { medianPingMs: null, peerComparison: null, tickSample: null };
  const since = new Date(
    Date.parse(at) - HEALTH_IMPACT_MINUTES * MINUTE_MS,
  ).toISOString();
  const tickSample = db
    .query<NonNullable<ConnectionVisit["tickSample"]>, string[]>(
      `SELECT captured_at AS capturedAt, tps_1m AS tps1m FROM server_health_samples
     WHERE captured_at > ? AND captured_at <= ? ORDER BY captured_at DESC LIMIT 1`,
    )
    .get(since, at);

  // The linked player contributes only this visit. Reconnecting peers get
  // one median each across their visits on the same platform in this window.
  const medians = db
    .query<PlayerMedian, string[]>(
      `WITH ranked AS (
       SELECT i.player_uuid AS uuid, i.ping_ms,
              ROW_NUMBER() OVER (PARTITION BY i.player_uuid ORDER BY i.ping_ms) AS rank,
              COUNT(*) OVER (PARTITION BY i.player_uuid) AS n
       FROM session_intervals i
       JOIN sessions s ON i.session_id = s.session_id AND i.player_uuid = s.player_uuid
       WHERE i.started_at >= ? AND i.started_at < ? AND i.ended_at <= ?
         AND i.ended_at > i.started_at AND i.connected_ms > 0 AND i.ping_ms > 0
         AND s.platform = ? AND (
           (i.player_uuid = ? AND i.session_id = ?) OR
           (i.player_uuid <> ? AND i.player_uuid NOT IN (${ANALYTICS_EXCLUDED_UUIDS_SQL_LIST}))
         )
     )
     SELECT uuid, AVG(ping_ms) AS median, EXISTS (
       SELECT 1 FROM sessions e WHERE e.player_uuid = ranked.uuid AND e.platform = ?
         AND e.ongoing = 0 AND e.end_reason = 'timeout' AND e.ended_at > ? AND e.ended_at <= ?
     ) AS timedOut FROM ranked
     WHERE rank BETWEEN (n + 1) / 2 AND (n + 2) / 2 GROUP BY uuid ORDER BY median`,
    )
    .all(
      since,
      at,
      at,
      row.platform,
      row.player_uuid,
      row.session_id,
      row.player_uuid,
      row.platform,
      since,
      at,
    );
  const medianPingMs =
    medians.find((p) => p.uuid === row.player_uuid)?.median ?? null;
  const peers = medians.filter((p) => p.uuid !== row.player_uuid);
  const lower = peers.at(Math.floor((peers.length - 1) / 2));
  const upper = peers.at(Math.floor(peers.length / 2));
  const peerComparison =
    lower !== undefined &&
    upper !== undefined &&
    peers.length >= MIN_COMPARISON_PLAYERS
      ? {
          players: peers.length,
          medianPingMs: (lower.median + upper.median) / 2,
          timeoutObserved: peers.some((p) => p.timedOut === 1),
        }
      : null;
  return { medianPingMs, peerComparison, tickSample };
}

export function queryOwnerConnection(
  db: Database,
  uuid: string,
  now: Date,
): OwnerConnectionResponse {
  const checkedAt = now.toISOString();
  const liveStart = loadServerState(db, checkedAt).onlineByUuid.get(
    uuid,
  )?.sessionStartedAt;
  const rows = db
    .query<VisitRow, [string, string, number]>(
      `SELECT session_id, player_uuid, started_at, ended_at, connected_ms, platform, ongoing, end_reason
     FROM sessions WHERE player_uuid = ? AND started_at <= ?
     ORDER BY started_at DESC, session_id DESC LIMIT ?`,
    )
    .all(uuid, checkedAt, OWNER_VISIT_LIMIT);
  const visits = rows.map((row): ConnectionVisit => {
    const outcome = visitOutcome(row, liveStart);
    const readings = savedReadings(db, row, checkedAt);
    const comparedAt =
      row.ended_at ??
      (outcome === "ongoing"
        ? checkedAt
        : (readings.lastReading?.recordedAt ?? null));
    return {
      sessionId: row.session_id,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      platform: row.platform,
      connectedMs: row.connected_ms,
      outcome,
      ...readings,
      comparedAt,
      ...comparison(db, row, comparedAt),
      reportCode: loadOwnerReportCode(db, uuid, row.session_id, now),
    };
  });
  return { uuid, checkedAt, visits };
}
