import type { Database } from "bun:sqlite";
import type { ServerHealthLatest } from "@shepherdjerred/storm-stats/shared/contract.ts";
import type {
  ServerHealthDetail,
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
  };
}

export function loadLatestServerHealthSummary(
  db: Database,
): ServerHealthLatest | null {
  const row = db
    .query<ServerHealthSampleRow, []>(
      `SELECT * FROM server_health_samples
       ORDER BY captured_at DESC
       LIMIT 1`,
    )
    .get();
  if (row !== null) {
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
  if (stored === null) {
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
