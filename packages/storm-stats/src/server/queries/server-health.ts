import type { Database } from "bun:sqlite";
import type {
  ServerHealthLatest,
  ViewerRole,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  HEALTH_IMPACT_MINUTES,
  HEALTH_WINDOW_SETTINGS,
  HIGH_LATENCY_MS,
  type ConnectionHistory,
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
import { visibleDetail } from "./server/health-visibility.ts";
import { DAY_MS } from "@shepherdjerred/storm-stats/server/time.ts";
import { ANALYTICS_EXCLUDED_UUIDS_SQL_LIST } from "@shepherdjerred/storm-stats/server/hygiene.ts";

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
  viewer: ViewerRole = "public",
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
    .query<{ ping: number | null; peak: number | null }, [string, string]>(
      `SELECT AVG(ping_ms) AS ping, MAX(ping_ms) AS peak FROM session_intervals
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
  const totals = db
    .query<
      ServerHealthSample["endings"] & { timedOutPlayers: number },
      [string, string]
    >(
      `SELECT COUNT(*) FILTER (WHERE end_reason = 'disconnect') AS disconnected,
            COUNT(*) FILTER (WHERE end_reason = 'timeout') AS timedOut,
            COUNT(DISTINCT player_uuid) FILTER (WHERE end_reason = 'timeout') AS timedOutPlayers,
            COUNT(*) FILTER (WHERE end_reason IN ('shutdown','interrupted')) AS shutdown,
            COUNT(*) FILTER (WHERE end_reason IS NULL OR end_reason NOT IN ('disconnect','timeout','shutdown','interrupted')) AS other
     FROM sessions WHERE ended_at > ? AND ended_at <= ? AND ongoing = 0
       AND player_uuid NOT IN (${ANALYTICS_EXCLUDED_UUIDS_SQL_LIST})`,
    )
    .get(since, at);
  if (totals === null) throw new Error("Missing session endings aggregate");
  const { timedOutPlayers, ...endings } = totals;
  return {
    sample: visibleDetail(rowToHealthDetail(row), row.online_players, viewer),
    onlinePlayers: row.online_players,
    sessions: sessions.length,
    measuredSessions: ping.length,
    highLatencySessions: ping.filter((ms) => ms >= HIGH_LATENCY_MS).length,
    pingP50: percentile(0.5),
    pingP95: percentile(0.95),
    pingP99: percentile(0.99),
    pingMax: sessions.reduce<number | null>(
      (max, { peak }) => (peak === null ? max : Math.max(max ?? 0, peak)),
      null,
    ),
    timedOutPlayers,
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

type ConnectionBucket = ConnectionHistory["buckets"][number];

type PlayerInterval = {
  bin: number;
  player_uuid: string;
  ping: number | null;
  peak: number | null;
  timeouts: number;
  latestTimeout: string | null;
};

/** Each player contributes once per bin, even if they repeatedly reconnect. */
function connectionHistory(
  db: Database,
  window: ServerHealthWindow,
  { since, now }: { since: string; now: string },
  health: readonly ServerHealthSampleRow[],
): ConnectionHistory {
  const { bucketMinutes } = HEALTH_WINDOW_SETTINGS[window];
  const width = bucketMinutes * 60_000;
  // Endings can arrive without intervals. Combine the two streams without
  // counting one ending for every interval in its session. Bins are (start, end].
  const players = db
    .query<PlayerInterval, [string, string, string, string, string, number]>(
      `WITH activity AS (
       SELECT ended_at, player_uuid,
              CASE WHEN connected_ms > 0 AND ended_at > started_at AND ping_ms > 0 THEN ping_ms END AS ping_ms,
              0 AS timed_out
       FROM session_intervals WHERE started_at >= ? AND ended_at <= ? AND ended_at > ?
       UNION ALL
       SELECT ended_at, player_uuid, NULL, CASE WHEN end_reason = 'timeout' THEN 1 ELSE 0 END
       FROM sessions WHERE ended_at > ? AND ended_at <= ? AND ongoing = 0
     )
     SELECT CAST(ROUND(unixepoch(ended_at, 'subsec') * 1000) - 1 AS INTEGER) / ? AS bin,
            player_uuid, AVG(ping_ms) AS ping, MAX(ping_ms) AS peak,
            SUM(timed_out) AS timeouts, MAX(ended_at) FILTER (WHERE timed_out) AS latestTimeout
     FROM activity WHERE player_uuid NOT IN (${ANALYTICS_EXCLUDED_UUIDS_SQL_LIST})
     GROUP BY bin, player_uuid ORDER BY bin, ping`,
    )
    .all(since, now, since, since, now, width);
  const affected = new Set<string>();
  let timeouts = 0;
  const bins = new Map<number, PlayerInterval[]>();
  for (const player of players) {
    const group = bins.get(player.bin);
    if (group === undefined) bins.set(player.bin, [player]);
    else group.push(player);
    if (player.timeouts > 0) affected.add(player.player_uuid);
    timeouts += player.timeouts;
  }

  const buckets: ConnectionBucket[] = [];
  let index = 0;
  function advanceThrough(at: string) {
    let sample = health[index];
    while (sample !== undefined && sample.captured_at <= at) {
      index++;
      sample = health[index];
    }
  }
  for (const [bin, group] of bins) {
    const start = new Date(
      Math.max(bin * width, Date.parse(since)),
    ).toISOString();
    const end = new Date(
      Math.min((bin + 1) * width, Date.parse(now)),
    ).toISOString();
    advanceThrough(start);
    const from = index;
    advanceThrough(end);
    buckets.push(
      summarizeConnections(
        group,
        { startedAt: start, endedAt: end },
        health.slice(from, index),
        health[index],
      ),
    );
  }
  return { bucketMinutes, timeouts, timedOutPlayers: affected.size, buckets };
}

function summarizeConnections(
  group: readonly PlayerInterval[],
  { startedAt, endedAt }: Pick<ConnectionBucket, "startedAt" | "endedAt">,
  samples: readonly ServerHealthSampleRow[],
  next: ServerHealthSampleRow | undefined,
): ConnectionBucket {
  const pings = group.flatMap(({ ping }) => (ping === null ? [] : [ping]));
  const median = pings[Math.ceil(pings.length / 2) - 1];
  const p95 = pings[Math.ceil(pings.length * 0.95) - 1];
  const affected = group.filter(({ timeouts }) => timeouts > 0);
  const latest = affected.reduce<string | null>(
    (max, { latestTimeout }) =>
      latestTimeout !== null && (max === null || latestTimeout > max)
        ? latestTimeout
        : max,
    null,
  );
  let inspectAt = samples.at(-1)?.captured_at ?? null;
  if (latest != null) {
    const following = samples.find((row) => row.captured_at >= latest) ?? next;
    // Only link a pin when its trailing five minutes contain the timeout.
    inspectAt =
      following !== undefined &&
      Date.parse(following.captured_at) - Date.parse(latest) <
        HEALTH_IMPACT_MINUTES * 60_000
        ? following.captured_at
        : null;
  }
  return {
    startedAt,
    endedAt,
    players: group.length,
    measuredPlayers: pings.length,
    pingP50: median === undefined ? null : Math.round(median),
    pingP95: p95 === undefined ? null : Math.round(p95),
    pingMax: group.reduce<number | null>(
      (max, { peak }) => (peak === null ? max : Math.max(max ?? 0, peak)),
      null,
    ),
    timeouts: affected.reduce((sum, player) => sum + player.timeouts, 0),
    timedOutPlayers: affected.length,
    minTps: samples.reduce<number | null>(
      (min, row) => Math.min(min ?? row.tps_1m, row.tps_1m),
      null,
    ),
    inspectAt,
  };
}

export function queryServerHealth(
  db: Database,
  window: ServerHealthWindow,
  nowIso: string,
  viewer: ViewerRole = "public",
): ServerHealthResponse {
  const sinceIso = new Date(
    Date.parse(nowIso) - HEALTH_WINDOW_SETTINGS[window].days * DAY_MS,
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

  let latest: ServerHealthDetail | null;
  if (latestRow === null) {
    const stored = parseStoredHealthJson(loadServerState(db).row.health_json);
    const online = stored?.worlds.reduce((sum, w) => sum + w.players, 0) ?? 0;
    latest = stored === null ? null : visibleDetail(stored, online, viewer);
  } else {
    latest = visibleDetail(
      rowToHealthDetail(latestRow),
      latestRow.online_players,
      viewer,
    );
  }

  return {
    generatedAt: nowIso,
    window,
    latest,
    connections: connectionHistory(
      db,
      window,
      { since: sinceIso, now: nowIso },
      rows,
    ),
    series: rows.map((row) => rowToSamplePoint(row)),
  };
}
