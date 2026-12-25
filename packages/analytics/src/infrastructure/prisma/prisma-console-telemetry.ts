import type { Pool } from "pg";
import {
  CONSOLE_LATENCY_ROW_LIMIT,
  CONSOLE_TELEMETRY_RETENTION_DAYS,
  type AnalyticsRepository,
  type ConsoleLatency,
} from "#infrastructure/repository.ts";

type Totals = { readonly totalGroups: number; readonly totalEvents: number };
type RouteRow = ConsoleLatency["routes"]["rows"][number] & Totals;
type SlowCallRow = ConsoleLatency["slowCalls"]["rows"][number] & Totals;

/** Slowest first, so a rare but very slow group is never cut off. */
const GROUP_COLUMNS = `
  MAX("duration_ms") AS "slowestMs",
  (COUNT(*) FILTER (WHERE "duration_capped"))::int AS "capped",
  (COUNT(*) FILTER (WHERE "outcome" = 'error'))::int AS "failed",
  (COUNT(*) OVER ())::int AS "totalGroups",
  (SUM(COUNT(*)) OVER ())::int AS "totalEvents"`;

const ROUTES_SQL = `
  SELECT "console", "route", "view", COALESCE("device_type", 'unknown') AS "device",
         (COUNT(*) FILTER (WHERE "outcome" = 'usable'))::int AS "usable",
         percentile_cont(0.5) WITHIN GROUP (ORDER BY "duration_ms") FILTER (WHERE "outcome" = 'usable') AS "p50Ms",
         percentile_cont(0.95) WITHIN GROUP (ORDER BY "duration_ms") FILTER (WHERE "outcome" = 'usable') AS "p95Ms",
         (COUNT(*) FILTER (WHERE "outcome" = 'abandoned'))::int AS "abandoned",
         percentile_cont(0.5) WITHIN GROUP (ORDER BY "duration_ms") FILTER (WHERE "outcome" = 'abandoned') AS "abandonedP50Ms",
         ${GROUP_COLUMNS}
  FROM "console_telemetry"
  WHERE "event" = 'console_route_view' AND "occurred_at" >= $1 AND "occurred_at" <= $2
  GROUP BY "console", "route", "view", "device"
  ORDER BY "slowestMs" DESC, "console", "route", "view", "device"
  LIMIT $3`;

const SLOW_CALLS_SQL = `
  SELECT "console", "route", "procedure", "optional",
         COUNT(*)::int AS "calls",
         percentile_cont(0.5) WITHIN GROUP (ORDER BY "duration_ms") AS "p50Ms",
         percentile_cont(0.95) WITHIN GROUP (ORDER BY "duration_ms") AS "p95Ms",
         (COUNT(*) FILTER (WHERE "outcome" = 'aborted'))::int AS "aborted",
         ${GROUP_COLUMNS}
  FROM "console_telemetry"
  WHERE "event" = 'console_api_slow' AND "occurred_at" >= $1 AND "occurred_at" <= $2
  GROUP BY "console", "route", "procedure", "optional"
  ORDER BY "slowestMs" DESC, "console", "procedure", "route", "optional"
  LIMIT $3`;

function totalsOf(rows: readonly Totals[]): Totals {
  const [first] = rows;
  return {
    totalGroups: first?.totalGroups ?? 0,
    totalEvents: first?.totalEvents ?? 0,
  };
}

export function prismaConsoleTelemetry(
  pool: Pool,
): Pick<
  AnalyticsRepository,
  | "recordConsoleTelemetry"
  | "getConsoleLatency"
  | "deleteExpiredConsoleTelemetry"
> {
  return {
    recordConsoleTelemetry: async (rows) => {
      const result = await pool.query(
        `INSERT INTO "console_telemetry" (
           "id", "occurred_at", "console", "client_id", "event", "route",
           "outcome", "duration_ms", "duration_capped", "view", "procedure",
           "batch_size", "optional", "browser", "device_type"
         )
         SELECT r."id", r."occurredAt", r."console", r."clientId", r."event",
                r."route", r."outcome", r."durationMs", r."durationCapped",
                r."view", r."procedure", r."batchSize", r."optional",
                r."browser", r."deviceType"
         FROM jsonb_to_recordset($1::jsonb) AS r(
           "id" uuid, "occurredAt" timestamptz, "console" text, "clientId" uuid,
           "event" text, "route" text, "outcome" text, "durationMs" int,
           "durationCapped" boolean, "view" text, "procedure" text,
           "batchSize" int, "optional" boolean, "browser" text, "deviceType" text
         )
         ON CONFLICT ("id") DO NOTHING`,
        [JSON.stringify(rows)],
      );
      return result.rowCount ?? 0;
    },
    getConsoleLatency: async (days, now = new Date()) => {
      const values = [
        new Date(now.getTime() - days * 86_400_000),
        now,
        CONSOLE_LATENCY_ROW_LIMIT,
      ];
      const [routes, slowCalls] = await Promise.all([
        pool.query<RouteRow>(ROUTES_SQL, values),
        pool.query<SlowCallRow>(SLOW_CALLS_SQL, values),
      ]);
      return {
        routes: {
          ...totalsOf(routes.rows),
          rows: routes.rows.map(
            ({ totalGroups: _groups, totalEvents: _events, ...row }) => row,
          ),
        },
        slowCalls: {
          ...totalsOf(slowCalls.rows),
          rows: slowCalls.rows.map(
            ({ totalGroups: _groups, totalEvents: _events, ...row }) => row,
          ),
        },
      };
    },
    deleteExpiredConsoleTelemetry: async (now = new Date()) => {
      const result = await pool.query(
        `DELETE FROM "console_telemetry" WHERE "occurred_at" < $1`,
        [
          new Date(
            now.getTime() - CONSOLE_TELEMETRY_RETENTION_DAYS * 86_400_000,
          ),
        ],
      );
      return result.rowCount ?? 0;
    },
  };
}
