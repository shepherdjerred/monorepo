import type { Pool } from "pg";
import { validateReadOnlySql } from "#domain/sql-guard.ts";
import type {
  FrictionInput,
  FrictionOutput,
  LiveEventsInput,
  LiveEventsOutput,
  SchemaInput,
  SchemaOutput,
  SessionTimelineInput,
  SessionTimelineOutput,
  SqlQueryInput,
  SqlQueryOutput,
} from "#shared/contract.ts";
import {
  FRICTION_SELECTOR_SQL,
  SqlParamBuilder,
  toIsoString,
  toNumber,
  toRecord,
} from "./prisma-sql-helpers.ts";
import { DAY_MS } from "#infrastructure/time-helpers.ts";

export async function prismaGetFriction(
  pool: Pool,
  input: FrictionInput,
  now = new Date(),
): Promise<FrictionOutput> {
  const start = new Date(now.getTime() - input.days * DAY_MS);
  const pb = new SqlParamBuilder();
  const where = pb.buildBaseWhere({
    start,
    end: now,
    siteKey: input.siteKey,
    stage: input.stage,
  });
  const limitParam = pb.add(input.limit);

  const [totalsRes, hotspotsRes] = await Promise.all([
    pool.query<{
      rageclicks: string;
      dead_clicks: string;
      affected_sessions: string;
    }>(
      `SELECT
         COUNT(*) FILTER (WHERE "event" = '$rageclick') AS rageclicks,
         COUNT(*) FILTER (WHERE "event" = '$dead_click') AS dead_clicks,
         COUNT(DISTINCT "session_id") FILTER (WHERE "session_id" IS NOT NULL) AS affected_sessions
       FROM "resolved_events"
       WHERE ${where} AND "event" IN ('$rageclick', '$dead_click')`,
      pb.values.slice(0, -1),
    ),
    pool.query<{
      site_key: string;
      host: string;
      pathname: string;
      selector: string;
      rageclicks: string;
      dead_clicks: string;
      total_friction: string;
      affected_sessions: string;
      last_seen_at: Date;
      sample_session_id: string | null;
    }>(
      `SELECT
         "site_key",
         COALESCE("host", "site_key") AS host,
         COALESCE("pathname", '(unknown)') AS pathname,
         ${FRICTION_SELECTOR_SQL} AS selector,
         COUNT(*) FILTER (WHERE "event" = '$rageclick') AS rageclicks,
         COUNT(*) FILTER (WHERE "event" = '$dead_click') AS dead_clicks,
         COUNT(*) AS total_friction,
         COUNT(DISTINCT "session_id") FILTER (WHERE "session_id" IS NOT NULL) AS affected_sessions,
         MAX("occurred_at") AS last_seen_at,
         MAX("session_id") AS sample_session_id
       FROM "resolved_events"
       WHERE ${where} AND "event" IN ('$rageclick', '$dead_click')
       GROUP BY "site_key", host, pathname, selector
       ORDER BY total_friction DESC, last_seen_at DESC
       LIMIT ${limitParam}`,
      pb.values,
    ),
  ]);

  const t = totalsRes.rows[0];
  return {
    windowDays: input.days,
    totals: {
      rageclicks: toNumber(t?.rageclicks),
      deadClicks: toNumber(t?.dead_clicks),
      affectedSessions: toNumber(t?.affected_sessions),
    },
    hotspots: hotspotsRes.rows.map((r) => ({
      siteKey: r.site_key,
      host: r.host,
      pathname: r.pathname,
      selector: r.selector,
      rageclicks: toNumber(r.rageclicks),
      deadClicks: toNumber(r.dead_clicks),
      totalFriction: toNumber(r.total_friction),
      affectedSessions: toNumber(r.affected_sessions),
      lastSeenAt: toIsoString(r.last_seen_at),
      sampleSessionId: r.sample_session_id,
    })),
  };
}

export async function prismaGetSessionTimeline(
  pool: Pool,
  input: SessionTimelineInput,
): Promise<SessionTimelineOutput | null> {
  const res = await pool.query<{
    id: string;
    occurred_at: Date;
    site_key: string;
    host: string | null;
    distinct_id: string;
    person_id: string;
    event: string;
    pathname: string | null;
    dwell_ms: number | null;
    max_scroll_pct: number | null;
    lcp_ms: number | null;
    inp_ms: number | null;
    cls: number | null;
    fcp_ms: number | null;
    country_code: string | null;
    city: string | null;
    browser: string | null;
    os: string | null;
    device_type: string | null;
    utm_source: string | null;
    utm_campaign: string | null;
    referrer_domain: string | null;
    properties: unknown;
  }>(
    `SELECT
       "id"::text, "occurred_at", "site_key", "host", "distinct_id", "person_id",
       "event", "pathname", "dwell_ms", "max_scroll_pct",
       "lcp_ms", "inp_ms", "cls", "fcp_ms",
       "country_code", "city", "browser", "os", "device_type",
       "utm_source", "utm_campaign", "referrer_domain", "properties"
     FROM "resolved_events"
     WHERE "session_id" = $1
     ORDER BY "occurred_at" ASC
     LIMIT 500`,
    [input.sessionId],
  );

  const first = res.rows[0];
  const last = res.rows.at(-1);
  if (first === undefined || last === undefined) return null;

  return {
    sessionId: input.sessionId,
    siteKey: first.site_key,
    host: first.host,
    distinctId: first.distinct_id,
    personId: first.person_id,
    startedAt: toIsoString(first.occurred_at),
    endedAt: toIsoString(last.occurred_at),
    durationMs: Math.max(
      0,
      new Date(last.occurred_at).getTime() -
        new Date(first.occurred_at).getTime(),
    ),
    countryCode: first.country_code,
    city: first.city,
    browser: first.browser,
    os: first.os,
    deviceType: first.device_type,
    utmSource: first.utm_source,
    utmCampaign: first.utm_campaign,
    referrerDomain: first.referrer_domain,
    events: res.rows.map((ev) => ({
      id: ev.id,
      occurredAt: toIsoString(ev.occurred_at),
      event: ev.event,
      pathname: ev.pathname,
      dwellMs: ev.dwell_ms,
      maxScrollPct: ev.max_scroll_pct,
      lcpMs: ev.lcp_ms,
      inpMs: ev.inp_ms,
      cls: ev.cls,
      fcpMs: ev.fcp_ms,
      properties: toRecord(ev.properties),
    })),
  };
}

export async function prismaGetLiveEvents(
  pool: Pool,
  input: LiveEventsInput,
): Promise<LiveEventsOutput> {
  const pb = new SqlParamBuilder();
  const clauses: string[] = ["true"];
  if (input.siteKey !== undefined) {
    clauses.push(`"site_key" = ${pb.add(input.siteKey)}`);
  }
  if (input.event !== undefined)
    clauses.push(`"event" = ${pb.add(input.event)}`);
  if (input.guildId !== undefined) {
    clauses.push(`"guild_id" = ${pb.add(input.guildId)}`);
  }
  if (input.distinctId !== undefined) {
    clauses.push(`"distinct_id" = ${pb.add(input.distinctId)}`);
  }
  if (input.sessionId !== undefined) {
    clauses.push(`"session_id" = ${pb.add(input.sessionId)}`);
  }
  if (input.stage !== "all") clauses.push(`"stage" = ${pb.add(input.stage)}`);
  if (input.before !== undefined) {
    clauses.push(`"occurred_at" < ${pb.add(new Date(input.before))}`);
  }
  const limitParam = pb.add(input.limit + 1);

  const res = await pool.query<{
    id: string;
    occurred_at: Date;
    received_at: Date;
    site_key: string;
    stage: string;
    source: string;
    event: string;
    distinct_id: string;
    person_id: string;
    guild_id: string | null;
    session_id: string | null;
    host: string | null;
    pathname: string | null;
    referrer_domain: string | null;
    utm_source: string | null;
    utm_campaign: string | null;
    country_code: string | null;
    browser: string | null;
    os: string | null;
    device_type: string | null;
    properties: unknown;
  }>(
    `SELECT
       "id"::text, "occurred_at", "received_at", "site_key", "stage", "source",
       "event", "distinct_id", "person_id", "guild_id", "session_id", "host", "pathname",
       "referrer_domain", "utm_source", "utm_campaign", "country_code",
       "browser", "os", "device_type", "properties"
     FROM "resolved_events"
     WHERE ${clauses.join(" AND ")}
     ORDER BY "occurred_at" DESC
     LIMIT ${limitParam}`,
    pb.values,
  );

  const hasMore = res.rows.length > input.limit;
  const page = res.rows.slice(0, input.limit);
  const last = page.at(-1);

  return {
    items: page.map((e) => ({
      id: e.id,
      occurredAt: toIsoString(e.occurred_at),
      receivedAt: toIsoString(e.received_at),
      siteKey: e.site_key,
      stage: e.stage,
      source: e.source,
      event: e.event,
      distinctId: e.distinct_id,
      personId: e.person_id,
      guildId: e.guild_id,
      sessionId: e.session_id,
      host: e.host,
      pathname: e.pathname,
      referrerDomain: e.referrer_domain,
      utmSource: e.utm_source,
      utmCampaign: e.utm_campaign,
      countryCode: e.country_code,
      browser: e.browser,
      os: e.os,
      deviceType: e.device_type,
      properties: toRecord(e.properties),
    })),
    nextBefore:
      hasMore && last !== undefined ? toIsoString(last.occurred_at) : null,
  };
}

export async function prismaGetSchema(
  pool: Pool,
  input: SchemaInput,
  now = new Date(),
): Promise<SchemaOutput> {
  const start = new Date(now.getTime() - input.days * DAY_MS);
  const pb = new SqlParamBuilder();
  const where = pb.buildBaseWhere({
    start,
    end: now,
    siteKey: input.siteKey,
    stage: input.stage,
  });

  const [summaryRes, keysRes] = await Promise.all([
    pool.query<{
      event: string;
      count: string;
      last_seen_at: Date;
      sources: string[];
      site_keys: string[];
    }>(
      `SELECT
         "event",
         COUNT(*) AS count,
         MAX("occurred_at") AS last_seen_at,
         ARRAY_AGG(DISTINCT "source" ORDER BY "source") AS sources,
         ARRAY_AGG(DISTINCT "site_key" ORDER BY "site_key") AS site_keys
       FROM "resolved_events"
       WHERE ${where}
       GROUP BY "event"
       ORDER BY count DESC, "event" ASC`,
      pb.values,
    ),
    pool.query<{ event: string; property_key: string }>(
      `SELECT DISTINCT e."event", k.property_key
       FROM "resolved_events" e
       CROSS JOIN LATERAL jsonb_object_keys(e."properties") AS k(property_key)
       WHERE ${where}
       ORDER BY e."event", k.property_key`,
      pb.values,
    ),
  ]);

  const keysByEvent = new Map<string, string[]>();
  for (const row of keysRes.rows) {
    const list = keysByEvent.get(row.event) ?? [];
    list.push(row.property_key);
    keysByEvent.set(row.event, list);
  }

  return {
    windowDays: input.days,
    events: summaryRes.rows.map((r) => ({
      event: r.event,
      count: toNumber(r.count),
      lastSeenAt: toIsoString(r.last_seen_at),
      sources: r.sources,
      siteKeys: r.site_keys,
      propertyKeys: keysByEvent.get(r.event) ?? [],
    })),
  };
}

export async function prismaExecuteReadOnlySql(
  pool: Pool,
  input: SqlQueryInput,
): Promise<SqlQueryOutput> {
  const started = performance.now();
  const validation = validateReadOnlySql(input.query);
  if (!validation.ok) throw new Error(validation.error);

  const client = await pool.connect();
  try {
    await client.query("BEGIN TRANSACTION READ ONLY");
    await client.query("SET LOCAL statement_timeout = '10000'");
    await client.query("SET LOCAL standard_conforming_strings = on");
    await client.query("SET LOCAL ROLE analytics_ro");

    const wrappedSql = `SELECT * FROM (${validation.sanitizedSql}) AS _analytics_q LIMIT $1`;
    const result = await client.query<Record<string, unknown>>(wrappedSql, [
      input.limit + 1,
    ]);

    const truncated = result.rows.length > input.limit;
    const rows = result.rows.slice(0, input.limit).map((row) => {
      const normalized: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(row)) {
        normalized[key] =
          typeof value === "bigint"
            ? Number(value)
            : value instanceof Date
              ? value.toISOString()
              : value;
      }
      return normalized;
    });

    return {
      columns: result.fields.map((f) => f.name),
      rows,
      rowCount: rows.length,
      truncated,
      durationMs: Math.round((performance.now() - started) * 100) / 100,
    };
  } finally {
    let rollbackFailed = false;
    await client.query("ROLLBACK").catch(() => {
      rollbackFailed = true;
    });
    client.release(rollbackFailed);
  }
}
