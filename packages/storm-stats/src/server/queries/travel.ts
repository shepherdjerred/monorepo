import type { Database } from "bun:sqlite";
import { WorldBucketSchema } from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  ProtectionActionSchema,
  ProtectionLandSchema,
  ProtectionReasonSchema,
  TravelRouteSchema,
  WORLD_CHANGE_ANOMALIES,
  WorldChangeAnomalySchema,
  WorldChangeCauseSchema,
  type ProtectionDenialsResponse,
  type StaffUnexpectedWorldChangesResponse,
  type TravelWindow,
  type UnexpectedWorldChange,
  type WorldChangesResponse,
} from "@shepherdjerred/storm-stats/shared/travel-contract.ts";
import type { WorldChangeRow } from "@shepherdjerred/storm-stats/server/schema-travel.ts";
import {
  addCalendarDays,
  DAY_MS,
  toPacificDay,
} from "@shepherdjerred/storm-stats/server/time.ts";
import { loadSkinHashLookup } from "./skin-hashes.ts";

/** Most route and breakdown rows returned; totals always cover every row. */
export const MAX_TRAVEL_GROUP_ROWS = 100;
/** Most unexpected world changes the staff list returns. */
export const MAX_UNEXPECTED_WORLD_CHANGES = 200;

const WINDOW_DAYS: Readonly<Record<TravelWindow, number>> = {
  "24h": 1,
  "7d": 7,
  "30d": 30,
};

type WindowRange = {
  readonly sinceIso: string;
  readonly nowIso: string;
  /** Ascending Pacific days the range touches, for zero-filled series. */
  readonly days: readonly string[];
};

function windowRange(window: TravelWindow, nowIso: string): WindowRange {
  const sinceIso = new Date(
    Date.parse(nowIso) - WINDOW_DAYS[window] * DAY_MS,
  ).toISOString();
  const lastDay = toPacificDay(nowIso);
  const days: string[] = [];
  for (let day = toPacificDay(sinceIso); day <= lastDay;) {
    days.push(day);
    day = addCalendarDays(day, 1);
  }
  return { sinceIso, nowIso, days };
}

export function queryWorldChanges(
  db: Database,
  window: TravelWindow,
  nowIso: string,
): WorldChangesResponse {
  const range = windowRange(window, nowIso);
  const params: [string, string] = [range.sinceIso, range.nowIso];
  const totals = db
    .query<
      { changes: number; unexpected: number | null; players: number },
      [string, string]
    >(
      `SELECT COUNT(*) AS changes, SUM(unexpected) AS unexpected,
              COUNT(DISTINCT player_uuid) AS players
       FROM world_changes WHERE occurred_at >= ? AND occurred_at <= ?`,
    )
    .get(...params);
  const routes = db
    .query<
      {
        from_world: string;
        to_world: string;
        cause: string;
        route: string | null;
        changes: number;
        unexpected: number;
      },
      [string, string, number]
    >(
      `SELECT from_world, to_world, cause, route,
              COUNT(*) AS changes, SUM(unexpected) AS unexpected
       FROM world_changes WHERE occurred_at >= ? AND occurred_at <= ?
       GROUP BY from_world, to_world, cause, route
       ORDER BY changes DESC, from_world, to_world, cause, route
       LIMIT ?`,
    )
    .all(...params, MAX_TRAVEL_GROUP_ROWS);
  const anomalyCounts = new Map(
    db
      .query<{ anomaly: string; count: number }, [string, string]>(
        `SELECT anomaly, COUNT(*) AS count FROM world_changes
         WHERE unexpected = 1 AND occurred_at >= ? AND occurred_at <= ?
         GROUP BY anomaly`,
      )
      .all(...params)
      .map((row) => [WorldChangeAnomalySchema.parse(row.anomaly), row.count]),
  );
  const dailyRows = db
    .query<
      { day: string; changes: number; unexpected: number },
      [string, string]
    >(
      `SELECT pacific_day AS day, COUNT(*) AS changes, SUM(unexpected) AS unexpected
       FROM world_changes WHERE occurred_at >= ? AND occurred_at <= ?
       GROUP BY pacific_day`,
    )
    .all(...params);
  const dailyByDay = new Map(dailyRows.map((row) => [row.day, row]));

  return {
    generatedAt: nowIso,
    window,
    totalChanges: totals?.changes ?? 0,
    unexpectedChanges: totals?.unexpected ?? 0,
    uniquePlayers: totals?.players ?? 0,
    routes: routes.map((row) => ({
      fromWorld: WorldBucketSchema.parse(row.from_world),
      toWorld: WorldBucketSchema.parse(row.to_world),
      cause: WorldChangeCauseSchema.parse(row.cause),
      route: TravelRouteSchema.nullable().parse(row.route),
      changes: row.changes,
      unexpected: row.unexpected,
    })),
    anomalies: WORLD_CHANGE_ANOMALIES.map((anomaly) => ({
      anomaly,
      count: anomalyCounts.get(anomaly) ?? 0,
    })),
    daily: range.days.map((day) => ({
      day,
      changes: dailyByDay.get(day)?.changes ?? 0,
      unexpected: dailyByDay.get(day)?.unexpected ?? 0,
    })),
  };
}

function toUnexpectedWorldChange(
  row: WorldChangeRow,
  skinHash: string | null,
): UnexpectedWorldChange {
  return {
    eventId: row.event_id,
    occurredAt: row.occurred_at,
    playerUuid: row.player_uuid,
    playerName: row.player_name,
    skinHash,
    fromWorld: WorldBucketSchema.parse(row.from_world),
    toWorld: WorldBucketSchema.parse(row.to_world),
    cause: WorldChangeCauseSchema.parse(row.cause),
    route: TravelRouteSchema.nullable().parse(row.route),
    netherOrigin: WorldBucketSchema.nullable().parse(row.nether_origin),
    anomaly: WorldChangeAnomalySchema.parse(row.anomaly),
  };
}

export function queryStaffUnexpectedWorldChanges(
  db: Database,
  window: TravelWindow,
  nowIso: string,
): StaffUnexpectedWorldChangesResponse {
  const range = windowRange(window, nowIso);
  const total =
    db
      .query<{ c: number }, [string, string]>(
        `SELECT COUNT(*) AS c FROM world_changes
         WHERE unexpected = 1 AND occurred_at >= ? AND occurred_at <= ?`,
      )
      .get(range.sinceIso, range.nowIso)?.c ?? 0;
  const rows = db
    .query<WorldChangeRow, [string, string, number]>(
      `SELECT * FROM world_changes
       WHERE unexpected = 1 AND occurred_at >= ? AND occurred_at <= ?
       ORDER BY occurred_at DESC, event_id
       LIMIT ?`,
    )
    .all(range.sinceIso, range.nowIso, MAX_UNEXPECTED_WORLD_CHANGES);
  const skinHashFor = loadSkinHashLookup(db);
  return {
    generatedAt: nowIso,
    window,
    total,
    items: rows.map((row) =>
      toUnexpectedWorldChange(row, skinHashFor(row.player_uuid)),
    ),
  };
}

function sumBy<K extends string>(
  db: Database,
  column: "action" | "reason" | "land",
  range: WindowRange,
  parse: (value: string) => K,
): { readonly key: K; readonly count: number }[] {
  return db
    .query<{ key: string; count: number }, [string, string]>(
      `SELECT ${column} AS key, SUM(count) AS count FROM protection_denials
       WHERE occurred_at >= ? AND occurred_at <= ?
       GROUP BY ${column}
       ORDER BY count DESC, key`,
    )
    .all(range.sinceIso, range.nowIso)
    .map((row) => ({ key: parse(row.key), count: row.count }));
}

export function queryProtectionDenials(
  db: Database,
  window: TravelWindow,
  nowIso: string,
): ProtectionDenialsResponse {
  const range = windowRange(window, nowIso);
  const total =
    db
      .query<{ total: number | null }, [string, string]>(
        `SELECT SUM(count) AS total FROM protection_denials
         WHERE occurred_at >= ? AND occurred_at <= ?`,
      )
      .get(range.sinceIso, range.nowIso)?.total ?? 0;
  const breakdown = db
    .query<
      { action: string; reason: string; land: string; count: number },
      [string, string, number]
    >(
      `SELECT action, reason, land, SUM(count) AS count FROM protection_denials
       WHERE occurred_at >= ? AND occurred_at <= ?
       GROUP BY action, reason, land
       ORDER BY count DESC, action, reason, land
       LIMIT ?`,
    )
    .all(range.sinceIso, range.nowIso, MAX_TRAVEL_GROUP_ROWS);
  const dailyRows = db
    .query<{ day: string; denials: number }, [string, string]>(
      `SELECT pacific_day AS day, SUM(count) AS denials FROM protection_denials
       WHERE occurred_at >= ? AND occurred_at <= ?
       GROUP BY pacific_day`,
    )
    .all(range.sinceIso, range.nowIso);
  const dailyByDay = new Map(dailyRows.map((row) => [row.day, row.denials]));

  return {
    generatedAt: nowIso,
    window,
    totalDenials: total,
    byAction: sumBy(db, "action", range, (v) =>
      ProtectionActionSchema.parse(v),
    ).map(({ key, count }) => ({ action: key, count })),
    byReason: sumBy(db, "reason", range, (v) =>
      ProtectionReasonSchema.parse(v),
    ).map(({ key, count }) => ({ reason: key, count })),
    byLand: sumBy(db, "land", range, (v) => ProtectionLandSchema.parse(v)).map(
      ({ key, count }) => ({ land: key, count }),
    ),
    breakdown: breakdown.map((row) => ({
      action: ProtectionActionSchema.parse(row.action),
      reason: ProtectionReasonSchema.parse(row.reason),
      land: ProtectionLandSchema.parse(row.land),
      count: row.count,
    })),
    daily: range.days.map((day) => ({
      day,
      denials: dailyByDay.get(day) ?? 0,
    })),
  };
}
