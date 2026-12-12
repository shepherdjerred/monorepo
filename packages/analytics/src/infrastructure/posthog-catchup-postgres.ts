import type { Pool, PoolClient } from "pg";
import type { NormalizedEvent } from "#domain/normalize.ts";
import type { CatchupTarget } from "./posthog-catchup.ts";

type Queryable = Pick<Pool | PoolClient, "query">;
type EventRow = NormalizedEvent & { readonly inputIndex: number };
const SELECT_COLUMNS = `e."id"::text AS "id", e."occurred_at" AS "occurredAt", e."insert_id" AS "insertId",
 e."site_key" AS "siteKey", e."stage", e."source", e."event", e."distinct_id" AS "distinctId",
 e."session_id" AS "sessionId", e."host", e."pathname", e."referrer_domain" AS "referrerDomain",
 e."utm_source" AS "utmSource", e."utm_medium" AS "utmMedium", e."utm_campaign" AS "utmCampaign",
 e."utm_content" AS "utmContent", e."guild_id" AS "guildId", e."country_code" AS "countryCode", e."city",
 e."browser", e."os", e."device_type" AS "deviceType", e."lcp_ms" AS "lcpMs", e."inp_ms" AS "inpMs",
 e."cls", e."fcp_ms" AS "fcpMs", e."dwell_ms" AS "dwellMs", e."max_scroll_pct" AS "maxScrollPct", e."properties"`;

async function readCandidates(
  db: Queryable,
  events: readonly NormalizedEvent[],
): Promise<NormalizedEvent[][]> {
  const byInput: NormalizedEvent[][] = events.map(() => []);
  // Bound query payloads. Source values remain parameters, never SQL text.
  for (let offset = 0; offset < events.length; offset += 500) {
    const input = events.slice(offset, offset + 500).map((event, index) => ({
      index: offset + index,
      occurredAt: event.occurredAt.toISOString(),
      siteKey: event.siteKey,
      insertId: event.insertId,
      event: event.event,
      distinctId: event.distinctId,
    }));
    const result = await db.query<EventRow>(
      `WITH input AS (
      SELECT * FROM jsonb_to_recordset($1::jsonb) AS x("index" int, "occurredAt" timestamptz,
        "siteKey" text, "insertId" text, event text, "distinctId" text)
    ) SELECT input."index" AS "inputIndex", ${SELECT_COLUMNS}
      FROM input JOIN "events" e ON e."occurred_at" = input."occurredAt" AND e."site_key" = input."siteKey"
        AND (e."insert_id" = input."insertId" OR (e."event" = input.event AND e."distinct_id" = input."distinctId"))`,
      [JSON.stringify(input)],
    );
    for (const row of result.rows) {
      const bucket = byInput[row.inputIndex];
      if (bucket === undefined)
        throw new Error("database returned invalid candidate index");
      bucket.push(row);
    }
  }
  return byInput;
}

/** Use with a read-only transaction to keep the whole preflight consistent. */
export function createPostgresCatchupReader(
  db: Queryable,
): Pick<CatchupTarget, "candidates"> {
  return {
    candidates: (events) => readCandidates(db, events),
  };
}
