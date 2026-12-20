import type { Pool } from "pg";
import type {
  FunnelInput,
  FunnelOutput,
  RetentionInput,
  RetentionOutput,
  TrendSeriesQuery,
  TrendsInput,
  TrendsOutput,
} from "#shared/contract.ts";
import {
  evaluateOrderedFunnel,
  type FunnelEntityEvent,
} from "#infrastructure/funnel-engine.ts";
import {
  sanitizeTimezone,
  SqlParamBuilder,
  toNumber,
} from "./prisma-sql-helpers.ts";
import {
  generateTimeBuckets,
  resolveTimeWindow,
} from "#infrastructure/time-helpers.ts";

function metricSqlFor(math: TrendSeriesQuery["math"]): string {
  switch (math) {
    case "dau":
      return `COUNT(DISTINCT "person_id")`;
    case "unique_sessions":
      return `COUNT(DISTINCT "session_id") FILTER (WHERE "session_id" IS NOT NULL)`;
    case "unique_guilds":
      return `COUNT(DISTINCT "guild_id") FILTER (WHERE "guild_id" IS NOT NULL)`;
    case "total":
      return `COUNT(*)`;
  }
}

async function queryTrendSeries(options: {
  readonly pool: Pool;
  readonly input: TrendsInput;
  readonly seriesSpec: TrendSeriesQuery;
  readonly start: Date;
  readonly end: Date;
  readonly tz: string;
  readonly buckets: readonly string[];
}): Promise<TrendsOutput["series"]> {
  const { pool, input, seriesSpec, start, end, tz, buckets } = options;
  const formatPattern =
    input.interval === "hour" ? `YYYY-MM-DD"T"HH24:00:00` : "YYYY-MM-DD";
  const truncUnit = input.interval;

  const pb = new SqlParamBuilder();
  const tzParam = pb.add(tz);
  const whereBase = pb.buildBaseWhere({
    start,
    end,
    siteKey: input.siteKey,
    stage: input.stage,
    source: input.source,
    filters: [...input.filters, ...seriesSpec.filters],
  });
  const eventClause =
    seriesSpec.event === null
      ? ""
      : `AND "event" = ${pb.add(seriesSpec.event)}`;
  const breakdownExpr =
    input.breakdown === undefined
      ? "NULL::text"
      : `COALESCE(${pb.fieldExpr(input.breakdown)}, '(none)')`;

  const res = await pool.query<{
    bucket: string;
    breakdown_value: string | null;
    value: string;
  }>(
    `SELECT
       to_char(date_trunc('${truncUnit}', "occurred_at" AT TIME ZONE ${tzParam}), '${formatPattern}') AS bucket,
       ${breakdownExpr} AS breakdown_value,
       ${metricSqlFor(seriesSpec.math)} AS value
     FROM "resolved_events"
     WHERE ${whereBase} ${eventClause}
     GROUP BY bucket, breakdown_value
     ORDER BY bucket ASC`,
    pb.values,
  );

  const grouped = new Map<string | null, Map<string, number>>();
  if (input.breakdown === undefined) grouped.set(null, new Map());
  for (const row of res.rows) {
    const bKey = input.breakdown === undefined ? null : row.breakdown_value;
    const map = grouped.get(bKey) ?? new Map<string, number>();
    map.set(row.bucket, toNumber(row.value));
    grouped.set(bKey, map);
  }

  const baseLabel = seriesSpec.label ?? seriesSpec.event ?? "All events";
  return [...grouped.entries()]
    .map(([breakdownValue, map]) => {
      const values = buckets.map((b) => map.get(b) ?? 0);
      return {
        label:
          breakdownValue === null
            ? baseLabel
            : `${baseLabel} · ${breakdownValue}`,
        event: seriesSpec.event,
        breakdownValue,
        values,
        total: values.reduce((a, b) => a + b, 0),
      };
    })
    .sort((a, b) => b.total - a.total)
    .slice(0, 25);
}

export async function prismaGetTrends(
  pool: Pool,
  input: TrendsInput,
  now = new Date(),
): Promise<TrendsOutput> {
  const { start, end } = resolveTimeWindow(input, now);
  const tz = sanitizeTimezone(input.timezone);
  const buckets = generateTimeBuckets(start, end, input.interval, tz);
  const perSeries = await Promise.all(
    input.series.map((seriesSpec) =>
      queryTrendSeries({ pool, input, seriesSpec, start, end, tz, buckets }),
    ),
  );
  return {
    interval: input.interval,
    buckets,
    series: perSeries.flat(),
  };
}

export async function prismaGetFunnel(
  pool: Pool,
  input: FunnelInput,
  now = new Date(),
): Promise<FunnelOutput> {
  const { start, end } = resolveTimeWindow(input, now);
  const pb = new SqlParamBuilder();
  const whereBase = pb.buildBaseWhere({
    start,
    end,
    siteKey: input.siteKey,
    stage: input.stage,
    source: input.source,
    filters: input.filters,
  });

  const entityExpr =
    input.entityKey === "guild"
      ? `"guild_id"`
      : input.entityKey === "distinct_id"
        ? `"distinct_id"`
        : `"person_id"`;

  const stepPredicates = input.steps.map((step) => {
    const parts = [`"event" = ${pb.add(step.event)}`];
    for (const f of step.filters) parts.push(pb.filterPredicate(f));
    return `(${parts.join(" AND ")})`;
  });

  const stepCols = stepPredicates
    .map((pred, idx) => `${pred} AS s_${String(idx)}`)
    .join(", ");

  const res = await pool.query<Record<string, unknown>>(
    `SELECT ${entityExpr}::text AS entity_id, "occurred_at", ${stepCols}
     FROM "resolved_events"
     WHERE ${whereBase}
       AND ${entityExpr} IS NOT NULL
       AND (${stepPredicates.join(" OR ")})
     ORDER BY entity_id ASC, "occurred_at" ASC`,
    pb.values,
  );

  const eventsByEntity = new Map<string, FunnelEntityEvent[]>();
  for (const row of res.rows) {
    const entityId =
      typeof row["entity_id"] === "string" ? row["entity_id"] : "";
    const occurredRaw = row["occurred_at"];
    const ts =
      occurredRaw instanceof Date
        ? occurredRaw.getTime()
        : typeof occurredRaw === "string"
          ? new Date(occurredRaw).getTime()
          : 0;
    const stepMatches = input.steps.map(
      (_, idx) => row[`s_${String(idx)}`] === true,
    );
    const list = eventsByEntity.get(entityId) ?? [];
    list.push({ ts, stepMatches });
    eventsByEntity.set(entityId, list);
  }

  return evaluateOrderedFunnel({
    steps: input.steps,
    windowMinutes: input.windowMinutes,
    eventsByEntity,
  });
}

export function buildRetentionQuery(
  input: RetentionInput,
  now = new Date(),
): { sql: string; values: unknown[]; tz: string } {
  const { start, end } = resolveTimeWindow(input, now);
  const tz = sanitizeTimezone(input.timezone);
  const pb = new SqlParamBuilder();
  const tzParam = pb.add(tz);
  const whereBase = pb.buildBaseWhere({
    start,
    end,
    siteKey: input.siteKey,
    stage: input.stage,
    source: input.source,
    filters: input.filters,
  });
  const cohortEventParam = pb.add(input.cohortEvent);
  const returnEventClause =
    input.returnEvent === null
      ? ""
      : `AND "event" = ${pb.add(input.returnEvent)}`;
  const truncUnit = input.period === "week" ? "week" : "day";
  const stepDays = input.period === "week" ? 7 : 1;

  const firstSeenGuard = input.firstSeenOnly
    ? `AND (
         ("properties"->>'first_seen_at') IS NULL
         OR ("occurred_at" AT TIME ZONE ${tzParam})::date =
            ((("properties"->>'first_seen_at')::timestamptz) AT TIME ZONE ${tzParam})::date
       )`
    : "";

  const cohortExpr = input.firstSeenOnly
    ? `MIN(
         date_trunc(
           '${truncUnit}',
           COALESCE(
             NULLIF("properties"->>'first_seen_at', '')::timestamptz,
             "occurred_at"
           ) AT TIME ZONE ${tzParam}
         )::date
       )`
    : `MIN(date_trunc('${truncUnit}', "occurred_at" AT TIME ZONE ${tzParam})::date)`;

  const incompleteFilter = input.excludeIncompleteFollowingPeriod
    ? `WHERE c.cohort_start < (date_trunc('${truncUnit}', ${pb.add(now)}::timestamptz AT TIME ZONE ${tzParam})::date - ${String(stepDays)})`
    : "";

  return {
    sql: `WITH base AS (
       SELECT "person_id", "event", "occurred_at", "properties"
       FROM "resolved_events"
       WHERE ${whereBase}
     ),
     cohorts AS (
       SELECT "person_id", ${cohortExpr} AS cohort_start
       FROM base
       WHERE "event" = ${cohortEventParam} ${firstSeenGuard}
       GROUP BY "person_id"
     ),
     activity AS (
       SELECT DISTINCT
         "person_id",
         date_trunc('${truncUnit}', "occurred_at" AT TIME ZONE ${tzParam})::date AS active_period
       FROM base
       WHERE true ${returnEventClause}
     ),
     cohort_sizes AS (
       SELECT cohort_start, COUNT(DISTINCT "person_id") AS cohort_size
       FROM cohorts
       GROUP BY cohort_start
     )
     SELECT
       to_char(c.cohort_start, 'YYYY-MM-DD') AS cohort_start,
       cs.cohort_size,
       ((a.active_period - c.cohort_start) / ${String(stepDays)}) AS period_offset,
       COUNT(DISTINCT a."person_id") AS returned_count
     FROM cohorts c
     INNER JOIN cohort_sizes cs ON cs.cohort_start = c.cohort_start
     LEFT JOIN activity a
       ON a."person_id" = c."person_id"
       AND a.active_period >= c.cohort_start
       AND ((a.active_period - c.cohort_start) % ${String(stepDays)}) = 0
       AND ((a.active_period - c.cohort_start) / ${String(stepDays)}) < ${String(input.periods)}
     ${incompleteFilter}
     GROUP BY c.cohort_start, cs.cohort_size, period_offset
     ORDER BY c.cohort_start ASC, period_offset ASC`,
    values: pb.values,
    tz,
  };
}

export async function prismaGetRetention(
  pool: Pool,
  input: RetentionInput,
  now = new Date(),
): Promise<RetentionOutput> {
  const { sql, values, tz } = buildRetentionQuery(input, now);
  const res = await pool.query<{
    cohort_start: string;
    cohort_size: string;
    period_offset: number | null;
    returned_count: string;
  }>(sql, values);

  const cohortMap = new Map<string, { cohortSize: number; counts: number[] }>();
  for (const row of res.rows) {
    const entry = cohortMap.get(row.cohort_start) ?? {
      cohortSize: toNumber(row.cohort_size),
      counts: Array.from({ length: input.periods }, () => 0),
    };
    if (
      row.period_offset !== null &&
      row.period_offset >= 0 &&
      row.period_offset < input.periods
    ) {
      entry.counts[row.period_offset] = toNumber(row.returned_count);
    }
    cohortMap.set(row.cohort_start, entry);
  }

  return {
    period: input.period,
    timezone: tz,
    periods: input.periods,
    cohorts: [...cohortMap.entries()].map(([cohortStart, entry]) => ({
      cohortStart,
      cohortSize: entry.cohortSize,
      counts: entry.counts,
      rates: entry.counts.map((c) =>
        entry.cohortSize === 0
          ? 0
          : Math.round((c / entry.cohortSize) * 10_000) / 10_000,
      ),
    })),
  };
}
