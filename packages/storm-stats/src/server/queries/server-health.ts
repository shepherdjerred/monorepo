import type { Database } from "bun:sqlite";
import type { ServerHealthLatest } from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  HEALTH_IMPACT_MINUTES,
  HIGH_LATENCY_MS,
  type ServerHealthSample,
  type ServerHealthDetail,
} from "@shepherdjerred/storm-stats/shared/health-sample.ts";
import type {
  ServerHealthResponse,
  ServerHealthSamplePoint,
  ServerHealthWindow,
} from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import { loadServerState } from "@shepherdjerred/storm-stats/server/player-activity.ts";
import {
  parseStoredHealthJson,
  parseWorldHealthArrayJson,
  type ServerHealthSampleRow,
} from "@shepherdjerred/storm-stats/server/schema-domains.ts";
import { DAY_MS } from "@shepherdjerred/storm-stats/server/time.ts";
import { ANALYTICS_EXCLUDED_UUIDS_SQL_LIST } from "@shepherdjerred/storm-stats/server/hygiene.ts";

function windowDurationMs(window: ServerHealthWindow): number {
  switch (window) {
    case "24h":
      return DAY_MS;
    case "7d":
      return 7 * DAY_MS;
    case "30d":
      return 30 * DAY_MS;
  }
}

function rowToSamplePoint(row: ServerHealthSampleRow): ServerHealthSamplePoint {
  return {
    capturedAt: row.captured_at,
    tps1m: row.tps_1m,
    tps5m: row.tps_5m,
    tps15m: row.tps_15m,
    msptAvg: row.mspt_avg,
    msptP95: row.mspt_p95,
    msptMax: row.mspt_max,
    heapUsedMb: row.heap_used_mb,
    heapMaxMb: row.heap_max_mb,
    loadedChunks: row.loaded_chunks,
    entities: row.entities,
    onlinePlayers: row.online_players,
    activeBots: row.active_bots,
    simulationLevel: row.simulation_level,
    simulationDistance: row.simulation_distance,
    monsterCap: row.monster_cap,
    animalCap: row.animal_cap,
  };
}

function rowToHealthDetail(row: ServerHealthSampleRow): ServerHealthDetail {
  return {
    capturedAt: row.captured_at,
    tps1m: row.tps_1m,
    tps5m: row.tps_5m,
    tps15m: row.tps_15m,
    msptAvg: row.mspt_avg,
    msptP95: row.mspt_p95,
    msptMax: row.mspt_max,
    heapUsedMb: row.heap_used_mb,
    heapMaxMb: row.heap_max_mb,
    activeBots: row.active_bots,
    activeRwfMatches: row.active_rwf_matches,
    activeArenaRuns: row.active_arena_runs,
    windmillRaining: row.windmill_raining === 1,
    windmillThundering: row.windmill_thundering === 1,
    moonPhase: row.moon_phase,
    worlds: parseWorldHealthArrayJson(row.worlds_json),
    simulationLevel: row.simulation_level,
    simulationDistance: row.simulation_distance,
    monsterCap: row.monster_cap,
    animalCap: row.animal_cap,
  };
}

export const LIVE_HEALTH_MAX_AGE_MS = 15 * 60 * 1000;

function isFreshHealthSample(capturedAt: string, nowIso: string): boolean {
  const capturedMs = Date.parse(capturedAt);
  const nowMs = Date.parse(nowIso);
  if (Number.isNaN(capturedMs) || Number.isNaN(nowMs)) {
    return false;
  }
  return capturedMs <= nowMs && nowMs - capturedMs <= LIVE_HEALTH_MAX_AGE_MS;
}

/** Only aggregate completed measurements near this sample, weighting sessions equally. */
export function queryServerHealthSample(
  db: Database,
  at: string,
): ServerHealthSample | null {
  const row = db
    .query<ServerHealthSampleRow, [string]>(
      "SELECT * FROM server_health_samples WHERE captured_at = ?",
    )
    .get(at);
  if (row === null) return null;
  const since = new Date(
    Date.parse(at) - HEALTH_IMPACT_MINUTES * 60_000,
  ).toISOString();
  const sessions = db
    .query<{ ping: number | null }, [string, string]>(
      `SELECT AVG(ping_ms) AS ping FROM session_intervals
     WHERE started_at >= ? AND ended_at <= ? AND player_uuid NOT IN (${ANALYTICS_EXCLUDED_UUIDS_SQL_LIST})
     GROUP BY session_id ORDER BY ping`,
    )
    .all(since, at);
  const ping = sessions.flatMap((session) =>
    session.ping === null ? [] : [session.ping],
  );
  function percentile(p: number) {
    const nearestRank = ping[Math.ceil(p * ping.length) - 1];
    return nearestRank === undefined ? null : Math.round(nearestRank);
  }
  const endings = db
    .query<ServerHealthSample["endings"], [string, string]>(
      `SELECT COUNT(*) FILTER (WHERE end_reason = 'disconnect') AS disconnected,
            COUNT(*) FILTER (WHERE end_reason = 'timeout') AS timedOut,
            COUNT(*) FILTER (WHERE end_reason IN ('shutdown','interrupted')) AS shutdown,
            COUNT(*) FILTER (WHERE end_reason IS NULL OR end_reason NOT IN ('disconnect','timeout','shutdown','interrupted')) AS other
     FROM sessions WHERE ended_at > ? AND ended_at <= ? AND ongoing = 0
       AND player_uuid NOT IN (${ANALYTICS_EXCLUDED_UUIDS_SQL_LIST})`,
    )
    .get(since, at);
  if (endings === null) throw new Error("Missing session endings aggregate");
  return {
    sample: rowToHealthDetail(row),
    onlinePlayers: row.online_players,
    sessions: sessions.length,
    measuredSessions: ping.length,
    highLatencySessions: ping.filter((ms) => ms >= HIGH_LATENCY_MS).length,
    pingP50: percentile(0.5),
    pingP95: percentile(0.95),
    pingP99: percentile(0.99),
    endings,
  };
}

export function loadLatestServerHealthSummary(
  db: Database,
  nowIso: string,
): ServerHealthLatest | null {
  const row = db
    .query<ServerHealthSampleRow, []>(
      `SELECT * FROM server_health_samples
       ORDER BY captured_at DESC
       LIMIT 1`,
    )
    .get();
  if (row !== null) {
    if (!isFreshHealthSample(row.captured_at, nowIso)) {
      return null;
    }
    return {
      tps1m: row.tps_1m,
      tps5m: row.tps_5m,
      tps15m: row.tps_15m,
      msptAvg: row.mspt_avg,
      msptP95: row.mspt_p95,
      msptMax: row.mspt_max,
      heapUsedMb: row.heap_used_mb,
      heapMaxMb: row.heap_max_mb,
      loadedChunks: row.loaded_chunks,
      entities: row.entities,
      activeBots: row.active_bots,
      activeRwfMatches: row.active_rwf_matches,
      activeArenaRuns: row.active_arena_runs,
      windmillRaining: row.windmill_raining === 1,
      windmillThundering: row.windmill_thundering === 1,
      moonPhase: row.moon_phase,
      capturedAt: row.captured_at,
    };
  }

  const { row: state } = loadServerState(db);
  const stored = parseStoredHealthJson(state.health_json);
  if (stored === null || !isFreshHealthSample(stored.capturedAt, nowIso)) {
    return null;
  }
  const loadedChunks = stored.worlds.reduce((s, w) => s + w.loadedChunks, 0);
  const entities = stored.worlds.reduce((s, w) => s + w.entities, 0);
  return {
    tps1m: stored.tps1m,
    tps5m: stored.tps5m,
    tps15m: stored.tps15m,
    msptAvg: stored.msptAvg,
    msptP95: stored.msptP95,
    msptMax: stored.msptMax,
    heapUsedMb: stored.heapUsedMb,
    heapMaxMb: stored.heapMaxMb,
    loadedChunks,
    entities,
    activeBots: stored.activeBots,
    activeRwfMatches: stored.activeRwfMatches,
    activeArenaRuns: stored.activeArenaRuns,
    windmillRaining: stored.windmillRaining,
    windmillThundering: stored.windmillThundering,
    moonPhase: stored.moonPhase,
    capturedAt: stored.capturedAt,
  };
}

export function queryServerHealth(
  db: Database,
  window: ServerHealthWindow,
  nowIso: string,
): ServerHealthResponse {
  const sinceIso = new Date(
    Date.parse(nowIso) - windowDurationMs(window),
  ).toISOString();

  const rows = db
    .query<ServerHealthSampleRow, [string, string]>(
      `SELECT * FROM server_health_samples
       WHERE captured_at >= ? AND captured_at <= ?
       ORDER BY captured_at ASC`,
    )
    .all(sinceIso, nowIso);

  const latestRow = db
    .query<ServerHealthSampleRow, []>(
      `SELECT * FROM server_health_samples
       ORDER BY captured_at DESC
       LIMIT 1`,
    )
    .get();

  const latest: ServerHealthDetail | null =
    latestRow === null
      ? parseStoredHealthJson(loadServerState(db).row.health_json)
      : rowToHealthDetail(latestRow);

  return {
    generatedAt: nowIso,
    window,
    latest,
    series: rows.map((row) => rowToSamplePoint(row)),
  };
}
