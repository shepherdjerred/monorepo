import type { Pool, PoolClient } from "pg";
import type { NormalizedEvent, PersonAction } from "#domain/normalize.ts";
import { presentedWriteTokenAccepted } from "#domain/write-token.ts";
import type { PublicSite } from "#shared/contract.ts";
import type {
  PinterestSyncPayload,
  PinterestSyncResult,
} from "#shared/ingest-contract.ts";
import { toIsoString, toNumber } from "./prisma-sql-helpers.ts";
import type {
  IngestResult,
  SiteSeedInput,
} from "#infrastructure/repository.ts";
import { DAY_MS } from "#infrastructure/time-helpers.ts";

const PARTITION_NAME_PATTERN = /^events_(\d{4})_(\d{2})$/u;

async function applyPersonActionTx(
  client: PoolClient,
  action: PersonAction,
): Promise<void> {
  const existing = await client.query<{ person_id: string }>(
    `SELECT "person_id"::text AS person_id FROM "person_distinct_ids" WHERE "distinct_id" = $1 FOR UPDATE`,
    [action.distinctId],
  );

  let primaryPersonId = existing.rows[0]?.person_id;
  if (primaryPersonId === undefined) {
    primaryPersonId = crypto.randomUUID();
    await client.query(
      `INSERT INTO "persons" ("id", "properties", "first_seen_at", "last_seen_at") VALUES ($1::uuid, '{}'::jsonb, $2, $2)`,
      [primaryPersonId, action.occurredAt],
    );
    await client.query(
      `INSERT INTO "person_distinct_ids" ("distinct_id", "person_id") VALUES ($1, $2::uuid) ON CONFLICT ("distinct_id") DO NOTHING`,
      [action.distinctId, primaryPersonId],
    );
    const reloaded = await client.query<{ person_id: string }>(
      `SELECT "person_id"::text AS person_id FROM "person_distinct_ids" WHERE "distinct_id" = $1`,
      [action.distinctId],
    );
    primaryPersonId = reloaded.rows[0]?.person_id ?? primaryPersonId;
  }

  if (
    action.kind === "identify" &&
    action.anonymousDistinctId !== null &&
    action.anonymousDistinctId !== action.distinctId
  ) {
    const anonRow = await client.query<{ person_id: string }>(
      `SELECT "person_id"::text AS person_id FROM "person_distinct_ids" WHERE "distinct_id" = $1 FOR UPDATE`,
      [action.anonymousDistinctId],
    );
    const anonPersonId = anonRow.rows[0]?.person_id;
    if (anonPersonId === undefined) {
      await client.query(
        `INSERT INTO "person_distinct_ids" ("distinct_id", "person_id") VALUES ($1, $2::uuid)
         ON CONFLICT ("distinct_id") DO UPDATE SET "person_id" = EXCLUDED."person_id"`,
        [action.anonymousDistinctId, primaryPersonId],
      );
    } else if (anonPersonId !== primaryPersonId) {
      await client.query(
        `UPDATE "persons" AS p
         SET "properties" = COALESCE(a."properties", '{}'::jsonb) || p."properties",
             "first_seen_at" = LEAST(p."first_seen_at", a."first_seen_at"),
             "last_seen_at" = GREATEST(p."last_seen_at", a."last_seen_at")
         FROM "persons" AS a
         WHERE p."id" = $1::uuid AND a."id" = $2::uuid`,
        [primaryPersonId, anonPersonId],
      );
      await client.query(
        `UPDATE "person_distinct_ids" SET "person_id" = $1::uuid WHERE "person_id" = $2::uuid`,
        [primaryPersonId, anonPersonId],
      );
      await client.query(`DELETE FROM "persons" WHERE "id" = $1::uuid`, [
        anonPersonId,
      ]);
    }
  }

  if (
    Object.keys(action.setProperties).length > 0 ||
    Object.keys(action.setOnceProperties).length > 0
  ) {
    await client.query(
      `UPDATE "persons"
       SET "properties" = (COALESCE($2::jsonb, '{}'::jsonb) || "properties") || COALESCE($3::jsonb, '{}'::jsonb),
           "first_seen_at" = LEAST("first_seen_at", $4),
           "last_seen_at" = GREATEST("last_seen_at", $4)
       WHERE "id" = $1::uuid`,
      [
        primaryPersonId,
        JSON.stringify(action.setOnceProperties),
        JSON.stringify(action.setProperties),
        action.occurredAt,
      ],
    );
  }
}

export async function prismaSeedSites(
  pool: Pool,
  entries: readonly SiteSeedInput[],
): Promise<number> {
  let inserted = 0;
  for (const entry of entries) {
    const res = await pool.query(
      `INSERT INTO "sites" ("site_key", "hostname", "aliases", "write_token", "enabled")
       VALUES ($1, $2, $3::text[], $4, true)
       ON CONFLICT ("site_key") DO UPDATE SET
         "hostname" = EXCLUDED."hostname",
         "aliases" = EXCLUDED."aliases",
         "write_token" = EXCLUDED."write_token",
         "updated_at" = CURRENT_TIMESTAMP`,
      [entry.siteKey, entry.hostname, [...entry.aliases], entry.writeToken],
    );
    inserted += res.rowCount ?? 0;
  }
  return inserted;
}

export async function prismaListSites(pool: Pool): Promise<PublicSite[]> {
  const res = await pool.query<{
    site_key: string;
    hostname: string;
    aliases: string[];
    enabled: boolean;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT "site_key", "hostname", "aliases", "enabled", "created_at", "updated_at"
     FROM "public_sites" ORDER BY "site_key" ASC`,
  );
  return res.rows.map((row) => ({
    siteKey: row.site_key,
    hostname: row.hostname,
    aliases: row.aliases,
    enabled: row.enabled,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  }));
}

export async function prismaValidateWriteToken(
  pool: Pool,
  siteKey: string | null,
  token: string,
): Promise<boolean> {
  const res =
    siteKey === null
      ? await pool.query<{ write_token: string }>(
          `SELECT "write_token" FROM "sites" WHERE "enabled" = true`,
        )
      : await pool.query<{ write_token: string }>(
          `SELECT "write_token" FROM "sites" WHERE "enabled" = true AND ("site_key" = $1 OR NOT EXISTS (SELECT 1 FROM "sites" WHERE "enabled" = true AND "site_key" = $1))`,
          [siteKey],
        );
  return presentedWriteTokenAccepted(
    res.rows.map((row) => row.write_token),
    token,
  );
}

async function insertEventChunk(
  client: PoolClient,
  chunk: readonly NormalizedEvent[],
): Promise<number> {
  const params: unknown[] = [];
  const tuples: string[] = [];

  for (const ev of chunk) {
    const base = params.length;
    params.push(
      ev.id,
      ev.occurredAt,
      ev.insertId,
      ev.siteKey,
      ev.stage,
      ev.source,
      ev.event,
      ev.distinctId,
      ev.sessionId,
      ev.host,
      ev.pathname,
      ev.referrerDomain,
      ev.utmSource,
      ev.utmMedium,
      ev.utmCampaign,
      ev.utmContent,
      ev.guildId,
      ev.countryCode,
      ev.city,
      ev.browser,
      ev.os,
      ev.deviceType,
      ev.lcpMs,
      ev.inpMs,
      ev.cls,
      ev.fcpMs,
      ev.dwellMs,
      ev.maxScrollPct,
      JSON.stringify(ev.properties),
    );
    const placeholders = Array.from({ length: 29 }, (_, idx) => {
      if (idx === 0) return `$${String(base + 1)}::uuid`;
      if (idx === 28) return `$${String(base + 29)}::jsonb`;
      return `$${String(base + idx + 1)}`;
    }).join(", ");
    tuples.push(`(${placeholders})`);
  }

  const result = await client.query(
    `INSERT INTO "events" (
      "id", "occurred_at", "insert_id", "site_key", "stage", "source",
      "event", "distinct_id", "session_id", "host", "pathname",
      "referrer_domain", "utm_source", "utm_medium", "utm_campaign", "utm_content",
      "guild_id", "country_code", "city", "browser", "os", "device_type",
      "lcp_ms", "inp_ms", "cls", "fcp_ms", "dwell_ms", "max_scroll_pct", "properties"
    ) VALUES ${tuples.join(", ")}
    ON CONFLICT ("occurred_at", "site_key", "insert_id") WHERE "insert_id" IS NOT NULL
    DO NOTHING`,
    params,
  );
  return result.rowCount ?? 0;
}

export async function prismaIngestEvents(
  pool: Pool,
  events: readonly NormalizedEvent[],
  personActions: readonly PersonAction[],
): Promise<IngestResult> {
  if (events.length === 0 && personActions.length === 0) {
    return { inserted: 0, duplicates: 0 };
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    let inserted = 0;
    for (let offset = 0; offset < events.length; offset += 100) {
      inserted += await insertEventChunk(
        client,
        events.slice(offset, offset + 100),
      );
    }
    for (const action of personActions) {
      await applyPersonActionTx(client, action);
    }
    await client.query("COMMIT");
    return { inserted, duplicates: Math.max(0, events.length - inserted) };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function prismaUpsertPinterestSync(
  pool: Pool,
  payload: PinterestSyncPayload,
): Promise<PinterestSyncResult> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const entity of payload.entities) {
      await client.query(
        `INSERT INTO "pinterest_entities" (
           "entity_type", "entity_id", "parent_id", "name", "status",
           "objective_type", "utm_campaign", "utm_content", "metadata", "updated_at"
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, NOW())
         ON CONFLICT ("entity_type", "entity_id") DO UPDATE SET
           "parent_id" = EXCLUDED."parent_id",
           "name" = EXCLUDED."name",
           "status" = EXCLUDED."status",
           "objective_type" = EXCLUDED."objective_type",
           "utm_campaign" = EXCLUDED."utm_campaign",
           "utm_content" = EXCLUDED."utm_content",
           "metadata" = EXCLUDED."metadata",
           "updated_at" = NOW()`,
        [
          entity.entityType,
          entity.entityId,
          entity.parentId ?? null,
          entity.name,
          entity.status,
          entity.objectiveType ?? null,
          entity.utmCampaign ?? null,
          entity.utmContent ?? null,
          JSON.stringify(entity.metadata ?? {}),
        ],
      );
    }
    for (const metric of payload.dailyMetrics) {
      await client.query(
        `INSERT INTO "pinterest_daily_metrics" (
           "day", "entity_type", "entity_id", "impressions", "clicks",
           "outbound_clicks", "spend_micros", "conversions", "ctr", "cpc_micros", "updated_at"
         ) VALUES ($1::date, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())
         ON CONFLICT ("day", "entity_type", "entity_id") DO UPDATE SET
           "impressions" = EXCLUDED."impressions",
           "clicks" = EXCLUDED."clicks",
           "outbound_clicks" = EXCLUDED."outbound_clicks",
           "spend_micros" = EXCLUDED."spend_micros",
           "conversions" = EXCLUDED."conversions",
           "ctr" = EXCLUDED."ctr",
           "cpc_micros" = EXCLUDED."cpc_micros",
           "updated_at" = NOW()`,
        [
          metric.day,
          metric.entityType,
          metric.entityId,
          metric.impressions,
          metric.clicks,
          metric.outboundClicks,
          metric.spendMicros,
          metric.conversions,
          metric.ctr ?? null,
          metric.cpcMicros ?? null,
        ],
      );
    }
    await client.query("COMMIT");
    return {
      entitiesUpserted: payload.entities.length,
      metricsUpserted: payload.dailyMetrics.length,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function prismaEnsurePartitions(
  pool: Pool,
  monthsAhead: number,
): Promise<number> {
  const res = await pool.query<{ created: number }>(
    `SELECT ensure_event_partitions($1::int) AS created`,
    [monthsAhead],
  );
  return toNumber(res.rows[0]?.created);
}

export async function prismaDropExpiredPartitions(
  pool: Pool,
  retentionMonths: number,
  now = new Date(),
): Promise<string[]> {
  const cutoff = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - retentionMonths, 1),
  );
  const res = await pool.query<{ partition_name: string }>(
    `SELECT child.relname AS partition_name
     FROM pg_inherits
     INNER JOIN pg_class parent ON pg_inherits.inhparent = parent.oid
     INNER JOIN pg_class child ON pg_inherits.inhrelid = child.oid
     WHERE parent.relname = 'events'
     ORDER BY child.relname ASC`,
  );

  const dropped: string[] = [];
  for (const row of res.rows) {
    const match = PARTITION_NAME_PATTERN.exec(row.partition_name);
    if (match === null) continue;
    const year = Number.parseInt(match[1] ?? "0", 10);
    const month = Number.parseInt(match[2] ?? "0", 10);
    const partEnd = new Date(Date.UTC(year, month, 1));
    if (partEnd <= cutoff) {
      await pool.query(`DROP TABLE IF EXISTS "${row.partition_name}"`);
      dropped.push(row.partition_name);
    }
  }
  return dropped;
}

export async function prismaRefreshDailyRollups(
  pool: Pool,
  days: number,
  now = new Date(),
): Promise<number> {
  const start = new Date(now.getTime() - days * DAY_MS);
  const res = await pool.query(
    `INSERT INTO "daily_site_rollups" (
       "day", "site_key", "host", "pageviews", "unique_visitors", "sessions",
       "rageclicks", "dead_clicks", "exceptions",
       "p75_lcp_ms", "p75_inp_ms", "p75_cls", "updated_at"
     )
     SELECT
       ("occurred_at" AT TIME ZONE 'UTC')::date AS day,
       "site_key",
       COALESCE("host", "site_key") AS host,
       COUNT(*) FILTER (WHERE "event" = '$pageview') AS pageviews,
       COUNT(DISTINCT CASE WHEN "event" = '$pageview' THEN "person_id" END) AS unique_visitors,
       COUNT(DISTINCT "session_id") FILTER (WHERE "session_id" IS NOT NULL) AS sessions,
       COUNT(*) FILTER (WHERE "event" = '$rageclick') AS rageclicks,
       COUNT(*) FILTER (WHERE "event" = '$dead_click') AS dead_clicks,
       COUNT(*) FILTER (WHERE "event" = '$exception') AS exceptions,
       percentile_cont(0.75) WITHIN GROUP (ORDER BY "lcp_ms") FILTER (WHERE "event" = '$web_vitals' AND "lcp_ms" IS NOT NULL) AS p75_lcp_ms,
       percentile_cont(0.75) WITHIN GROUP (ORDER BY "inp_ms") FILTER (WHERE "event" = '$web_vitals' AND "inp_ms" IS NOT NULL) AS p75_inp_ms,
       percentile_cont(0.75) WITHIN GROUP (ORDER BY "cls") FILTER (WHERE "event" = '$web_vitals' AND "cls" IS NOT NULL) AS p75_cls,
       NOW()
     FROM "resolved_events"
     WHERE "occurred_at" >= $1 AND "occurred_at" <= $2 AND "stage" = 'prod'
     GROUP BY day, "site_key", host
     ON CONFLICT ("day", "site_key", "host") DO UPDATE SET
       "pageviews" = EXCLUDED."pageviews",
       "unique_visitors" = EXCLUDED."unique_visitors",
       "sessions" = EXCLUDED."sessions",
       "rageclicks" = EXCLUDED."rageclicks",
       "dead_clicks" = EXCLUDED."dead_clicks",
       "exceptions" = EXCLUDED."exceptions",
       "p75_lcp_ms" = EXCLUDED."p75_lcp_ms",
       "p75_inp_ms" = EXCLUDED."p75_inp_ms",
       "p75_cls" = EXCLUDED."p75_cls",
       "updated_at" = NOW()`,
    [start, now],
  );
  return res.rowCount ?? 0;
}
