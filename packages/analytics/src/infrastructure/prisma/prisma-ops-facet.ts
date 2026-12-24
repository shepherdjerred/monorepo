import type { AnalyticsFacet } from "@shepherdjerred/ops-model/facets.ts";
import type { Pool } from "pg";
import type { OpsFacetInput } from "#shared/contract.ts";
import { OPS_FUNNEL_DEFINITIONS } from "#shared/dashboards.ts";
import { toNullableNumber, toNumber } from "./prisma-sql-helpers.ts";
import { STORM_OWNER_DISTINCT_ID_SQL } from "#infrastructure/storm-exclusions.ts";
import { HOUR_MS, utcDayStrings } from "#infrastructure/time-helpers.ts";

export async function prismaGetOpsFacet(
  pool: Pool,
  input?: OpsFacetInput,
  now = new Date(),
): Promise<AnalyticsFacet> {
  const days7 = utcDayStrings(7, now);
  const start7d = new Date(
    `${days7[0] ?? now.toISOString().slice(0, 10)}T00:00:00.000Z`,
  );
  const cutoff24h = new Date(now.getTime() - 24 * HOUR_MS);
  const funnelEvents = [
    ...new Set(
      OPS_FUNNEL_DEFINITIONS.flatMap((f) => f.steps.map((s) => s.event)),
    ),
  ];

  const [
    sitesRes,
    trafficRes,
    dailyRes,
    vitalsRes,
    topPagesRes,
    topRefsRes,
    funnelCountsRes,
  ] = await Promise.all([
    pool.query<{ site_key: string; hostname: string }>(
      `SELECT "site_key", "hostname" FROM "public_sites"`,
    ),
    pool.query<{
      site_key: string;
      host: string;
      pageviews_24h: string;
      dau_24h: string;
      wau_7d: string;
      exceptions_24h: string;
      rageclicks_24h: string;
    }>(
      `SELECT
         "site_key",
         COALESCE("host", "site_key") AS host,
         COUNT(*) FILTER (WHERE "event" = '$pageview' AND "occurred_at" >= $3) AS pageviews_24h,
         COUNT(DISTINCT CASE WHEN "event" = '$pageview' AND "occurred_at" >= $3 THEN "person_id" END) AS dau_24h,
         COUNT(DISTINCT CASE WHEN "event" = '$pageview' THEN "person_id" END) AS wau_7d,
         COUNT(*) FILTER (WHERE "event" = '$exception' AND "occurred_at" >= $3) AS exceptions_24h,
         COUNT(*) FILTER (WHERE "event" = '$rageclick' AND "occurred_at" >= $3) AS rageclicks_24h
       FROM "resolved_events"
       WHERE "occurred_at" >= $1 AND "occurred_at" <= $2
         AND "stage" = 'prod'
         AND "event" IN ('$pageview', '$exception', '$rageclick')
       GROUP BY "site_key", host`,
      [start7d, now, cutoff24h],
    ),
    pool.query<{
      site_key: string;
      host: string;
      day: string;
      pageviews: string;
    }>(
      `SELECT
         "site_key",
         COALESCE("host", "site_key") AS host,
         to_char("occurred_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
         COUNT(*) AS pageviews
       FROM "resolved_events"
       WHERE "occurred_at" >= $1 AND "occurred_at" <= $2
         AND "stage" = 'prod'
         AND "event" = '$pageview'
       GROUP BY "site_key", host, day`,
      [start7d, now],
    ),
    pool.query<{
      host: string;
      lcp_p75: number | null;
      inp_p75: number | null;
    }>(
      `SELECT
         COALESCE("host", '(none)') AS host,
         percentile_cont(0.75) WITHIN GROUP (ORDER BY "lcp_ms") FILTER (WHERE "lcp_ms" IS NOT NULL) AS lcp_p75,
         percentile_cont(0.75) WITHIN GROUP (ORDER BY "inp_ms") FILTER (WHERE "inp_ms" IS NOT NULL) AS inp_p75
       FROM "resolved_events"
       WHERE "occurred_at" >= $1 AND "occurred_at" <= $2
         AND "stage" = 'prod'
         AND "event" = '$web_vitals'
       GROUP BY host`,
      [cutoff24h, now],
    ),
    pool.query<{ host: string; path: string; pageviews: string }>(
      `SELECT
         COALESCE("host", '(none)') AS host,
         COALESCE("pathname", '/') AS path,
         COUNT(*) AS pageviews
       FROM "resolved_events"
       WHERE "occurred_at" >= $1 AND "occurred_at" <= $2
         AND "stage" = 'prod'
         AND "event" = '$pageview'
       GROUP BY host, path
       ORDER BY pageviews DESC
       LIMIT 20`,
      [cutoff24h, now],
    ),
    pool.query<{ domain: string; count: string }>(
      `SELECT
         "referrer_domain" AS domain,
         COUNT(*) AS count
       FROM "resolved_events"
       WHERE "occurred_at" >= $1 AND "occurred_at" <= $2
         AND "stage" = 'prod'
         AND "event" = '$pageview'
         AND "referrer_domain" IS NOT NULL
         AND "referrer_domain" <> ''
         AND "referrer_domain" <> '$direct'
       GROUP BY "referrer_domain"
       ORDER BY count DESC
       LIMIT 15`,
      [cutoff24h, now],
    ),
    pool.query<{ event: string; count_24h: string; count_7d: string }>(
      `SELECT
         "event",
         COUNT(*) FILTER (WHERE "occurred_at" >= $3) AS count_24h,
         COUNT(*) AS count_7d
       FROM "resolved_events"
       WHERE "occurred_at" >= $1 AND "occurred_at" <= $2
         AND "stage" = 'prod' AND ${STORM_OWNER_DISTINCT_ID_SQL}
         AND "event" = ANY($4::text[])
       GROUP BY "event"`,
      [start7d, now, cutoff24h, funnelEvents],
    ),
  ]);

  const dailyMap = new Map<string, Map<string, number>>();
  for (const row of dailyRes.rows) {
    const key = `${row.site_key}\u0000${row.host}`;
    const m = dailyMap.get(key) ?? new Map<string, number>();
    m.set(row.day, toNumber(row.pageviews));
    dailyMap.set(key, m);
  }

  const vitalsMap = new Map(vitalsRes.rows.map((v) => [v.host, v]));
  const seenKeys = new Set<string>();
  const sites: AnalyticsFacet["sites"] = trafficRes.rows.map((row) => {
    const siteKey = row.site_key === "unknown" ? null : row.site_key;
    if (siteKey !== null) seenKeys.add(siteKey);
    seenKeys.add(row.host);
    const seriesMap = dailyMap.get(`${row.site_key}\u0000${row.host}`);
    const v = vitalsMap.get(row.host);
    return {
      siteKey,
      host: row.host,
      pageviews24h: toNumber(row.pageviews_24h),
      dau24h: toNumber(row.dau_24h),
      wau7d: toNumber(row.wau_7d),
      dailySeries7d: days7.map((d) => seriesMap?.get(d) ?? 0),
      p75LcpMs: toNullableNumber(v?.lcp_p75),
      p75InpMs: toNullableNumber(v?.inp_p75),
      exceptions24h: toNumber(row.exceptions_24h),
      rageclicks24h: toNumber(row.rageclicks_24h),
    };
  });

  for (const s of sitesRes.rows) {
    if (!seenKeys.has(s.site_key) && !seenKeys.has(s.hostname)) {
      seenKeys.add(s.site_key);
      sites.push({
        siteKey: s.site_key,
        host: s.hostname,
        pageviews24h: 0,
        dau24h: 0,
        wau7d: 0,
        dailySeries7d: [0, 0, 0, 0, 0, 0, 0],
        p75LcpMs: null,
        p75InpMs: null,
        exceptions24h: 0,
        rageclicks24h: 0,
      });
    }
  }

  for (const requestedKey of input?.siteKeys ?? []) {
    if (!seenKeys.has(requestedKey)) {
      seenKeys.add(requestedKey);
      sites.push({
        siteKey: requestedKey,
        host: requestedKey,
        pageviews24h: 0,
        dau24h: 0,
        wau7d: 0,
        dailySeries7d: [0, 0, 0, 0, 0, 0, 0],
        p75LcpMs: null,
        p75InpMs: null,
        exceptions24h: 0,
        rageclicks24h: 0,
      });
    }
  }

  sites.sort(
    (a, b) =>
      b.pageviews24h - a.pageviews24h ||
      b.wau7d - a.wau7d ||
      a.host.localeCompare(b.host),
  );

  const funnelMap = new Map(
    funnelCountsRes.rows.map((r) => [
      r.event,
      { count24h: toNumber(r.count_24h), count7d: toNumber(r.count_7d) },
    ]),
  );

  return {
    totalPageviews24h: sites.reduce((s, r) => s + r.pageviews24h, 0),
    totalDau24h: sites.reduce((s, r) => s + r.dau24h, 0),
    totalWau7d: sites.reduce((s, r) => s + r.wau7d, 0),
    totalExceptions24h: sites.reduce((s, r) => s + r.exceptions24h, 0),
    sites,
    topPages: topPagesRes.rows.map((p) => ({
      host: p.host,
      path: p.path,
      pageviews24h: toNumber(p.pageviews),
    })),
    topReferrers: topRefsRes.rows.map((r) => ({
      referrer: r.domain,
      pageviews24h: toNumber(r.count),
    })),
    funnels: OPS_FUNNEL_DEFINITIONS.map((def) => ({
      id: def.id,
      name: def.name,
      steps: def.steps.map((step) => {
        const c = funnelMap.get(step.event);
        return {
          label: step.label,
          count24h: c?.count24h ?? 0,
          count7d: c?.count7d ?? 0,
        };
      }),
    })),
  };
}
