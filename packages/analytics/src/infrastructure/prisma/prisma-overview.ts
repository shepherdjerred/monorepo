import type { Pool } from "pg";
import type { OverviewInput, OverviewOutput } from "#shared/contract.ts";
import type { DashboardTableCell } from "#shared/dashboards.ts";
import {
  SqlParamBuilder,
  toNullableNumber,
  toNumber,
} from "./prisma-sql-helpers.ts";
import type { WebsiteBreakdownTables } from "#infrastructure/repository.ts";
import {
  DAY_MS,
  HOUR_MS,
  utcDayStrings,
} from "#infrastructure/time-helpers.ts";

export async function prismaGetOverview(
  pool: Pool,
  input: OverviewInput,
  now = new Date(),
): Promise<OverviewOutput> {
  const days = input.days;
  const buckets = utcDayStrings(days, now);
  const start = new Date(
    `${buckets[0] ?? now.toISOString().slice(0, 10)}T00:00:00.000Z`,
  );
  const cutoff24h = new Date(now.getTime() - 24 * HOUR_MS);
  const stageClause = input.stage === "all" ? "" : `AND "stage" = $3`;
  const baseParams =
    input.stage === "all" ? [start, now] : [start, now, input.stage];
  const c24 = `$${String(baseParams.length + 1)}`;

  const [sitesRes, totalsRes, perSiteRes, dailyRes, topPagesRes, topRefsRes] =
    await Promise.all([
      pool.query<{ site_key: string; hostname: string }>(
        `SELECT "site_key", "hostname" FROM "public_sites"`,
      ),
      pool.query<{
        events_24h: string;
        events_window: string;
        pageviews_24h: string;
        pageviews_window: string;
        visitors_24h: string;
        visitors_window: string;
        sessions_window: string;
        rageclicks_24h: string;
        dead_clicks_24h: string;
        exceptions_24h: string;
      }>(
        `SELECT
           COUNT(*) FILTER (WHERE "occurred_at" >= ${c24}) AS events_24h,
           COUNT(*) AS events_window,
           COUNT(*) FILTER (WHERE "event" = '$pageview' AND "occurred_at" >= ${c24}) AS pageviews_24h,
           COUNT(*) FILTER (WHERE "event" = '$pageview') AS pageviews_window,
           COUNT(DISTINCT CASE WHEN "event" = '$pageview' AND "occurred_at" >= ${c24} THEN "person_id" END) AS visitors_24h,
           COUNT(DISTINCT CASE WHEN "event" = '$pageview' THEN "person_id" END) AS visitors_window,
           COUNT(DISTINCT "session_id") FILTER (WHERE "session_id" IS NOT NULL) AS sessions_window,
           COUNT(*) FILTER (WHERE "event" = '$rageclick' AND "occurred_at" >= ${c24}) AS rageclicks_24h,
           COUNT(*) FILTER (WHERE "event" = '$dead_click' AND "occurred_at" >= ${c24}) AS dead_clicks_24h,
           COUNT(*) FILTER (WHERE "event" = '$exception' AND "occurred_at" >= ${c24}) AS exceptions_24h
         FROM "resolved_events"
         WHERE "occurred_at" >= $1 AND "occurred_at" <= $2 ${stageClause}`,
        [...baseParams, cutoff24h],
      ),
      pool.query<{
        site_key: string;
        host: string | null;
        pageviews_24h: string;
        pageviews_window: string;
        visitors_24h: string;
        visitors_window: string;
        sessions_window: string;
        p75_lcp_ms: number | null;
        p75_inp_ms: number | null;
        p75_cls: number | null;
        rageclicks_24h: string;
        dead_clicks_24h: string;
        exceptions_24h: string;
      }>(
        `SELECT
           "site_key",
           MAX("host") AS host,
           COUNT(*) FILTER (WHERE "event" = '$pageview' AND "occurred_at" >= ${c24}) AS pageviews_24h,
           COUNT(*) FILTER (WHERE "event" = '$pageview') AS pageviews_window,
           COUNT(DISTINCT CASE WHEN "event" = '$pageview' AND "occurred_at" >= ${c24} THEN "person_id" END) AS visitors_24h,
           COUNT(DISTINCT CASE WHEN "event" = '$pageview' THEN "person_id" END) AS visitors_window,
           COUNT(DISTINCT "session_id") FILTER (WHERE "session_id" IS NOT NULL) AS sessions_window,
           percentile_cont(0.75) WITHIN GROUP (ORDER BY "lcp_ms") FILTER (WHERE "event" = '$web_vitals' AND "lcp_ms" IS NOT NULL) AS p75_lcp_ms,
           percentile_cont(0.75) WITHIN GROUP (ORDER BY "inp_ms") FILTER (WHERE "event" = '$web_vitals' AND "inp_ms" IS NOT NULL) AS p75_inp_ms,
           percentile_cont(0.75) WITHIN GROUP (ORDER BY "cls") FILTER (WHERE "event" = '$web_vitals' AND "cls" IS NOT NULL) AS p75_cls,
           COUNT(*) FILTER (WHERE "event" = '$rageclick' AND "occurred_at" >= ${c24}) AS rageclicks_24h,
           COUNT(*) FILTER (WHERE "event" = '$dead_click' AND "occurred_at" >= ${c24}) AS dead_clicks_24h,
           COUNT(*) FILTER (WHERE "event" = '$exception' AND "occurred_at" >= ${c24}) AS exceptions_24h
         FROM "resolved_events"
         WHERE "occurred_at" >= $1 AND "occurred_at" <= $2 ${stageClause}
         GROUP BY "site_key"`,
        [...baseParams, cutoff24h],
      ),
      pool.query<{ site_key: string; day: string; pageviews: string }>(
        `SELECT
           "site_key",
           to_char("occurred_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
           COUNT(*) AS pageviews
         FROM "resolved_events"
         WHERE "occurred_at" >= $1 AND "occurred_at" <= $2 AND "event" = '$pageview' ${stageClause}
         GROUP BY "site_key", day`,
        baseParams,
      ),
      pool.query<{
        site_key: string;
        host: string;
        pathname: string;
        pageviews: string;
        visitors: string;
      }>(
        `SELECT
           "site_key",
           COALESCE("host", "site_key") AS host,
           COALESCE("pathname", '/') AS pathname,
           COUNT(*) AS pageviews,
           COUNT(DISTINCT "person_id") AS visitors
         FROM "resolved_events"
         WHERE "occurred_at" >= $1 AND "occurred_at" <= $2 AND "event" = '$pageview' ${stageClause}
         GROUP BY "site_key", host, pathname
         ORDER BY pageviews DESC
         LIMIT 20`,
        baseParams,
      ),
      pool.query<{ domain: string; pageviews: string; visitors: string }>(
        `SELECT
           "referrer_domain" AS domain,
           COUNT(*) AS pageviews,
           COUNT(DISTINCT "person_id") AS visitors
         FROM "resolved_events"
         WHERE "occurred_at" >= $1 AND "occurred_at" <= $2
           AND "event" = '$pageview'
           AND "referrer_domain" IS NOT NULL
           AND "referrer_domain" <> ''
           AND "referrer_domain" <> '$direct'
           ${stageClause}
         GROUP BY "referrer_domain"
         ORDER BY pageviews DESC
         LIMIT 15`,
        baseParams,
      ),
    ]);

  const dailyBySite = new Map<string, Map<string, number>>();
  for (const row of dailyRes.rows) {
    const m = dailyBySite.get(row.site_key) ?? new Map<string, number>();
    m.set(row.day, toNumber(row.pageviews));
    dailyBySite.set(row.site_key, m);
  }

  const hostMap = new Map(sitesRes.rows.map((s) => [s.site_key, s.hostname]));
  const seenKeys = new Set<string>();
  const siteRows: OverviewOutput["sites"] = perSiteRes.rows.map((r) => {
    seenKeys.add(r.site_key);
    const dayMap = dailyBySite.get(r.site_key);
    return {
      siteKey: r.site_key,
      hostname: hostMap.get(r.site_key) ?? r.host ?? r.site_key,
      pageviews24h: toNumber(r.pageviews_24h),
      pageviewsWindow: toNumber(r.pageviews_window),
      uniqueVisitors24h: toNumber(r.visitors_24h),
      uniqueVisitorsWindow: toNumber(r.visitors_window),
      sessionsWindow: toNumber(r.sessions_window),
      dailySeries: buckets.map((b) => dayMap?.get(b) ?? 0),
      p75LcpMs: toNullableNumber(r.p75_lcp_ms),
      p75InpMs: toNullableNumber(r.p75_inp_ms),
      p75Cls: toNullableNumber(r.p75_cls),
      rageclicks24h: toNumber(r.rageclicks_24h),
      deadClicks24h: toNumber(r.dead_clicks_24h),
      exceptions24h: toNumber(r.exceptions_24h),
    };
  });

  for (const s of sitesRes.rows) {
    if (!seenKeys.has(s.site_key)) {
      siteRows.push({
        siteKey: s.site_key,
        hostname: s.hostname,
        pageviews24h: 0,
        pageviewsWindow: 0,
        uniqueVisitors24h: 0,
        uniqueVisitorsWindow: 0,
        sessionsWindow: 0,
        dailySeries: buckets.map(() => 0),
        p75LcpMs: null,
        p75InpMs: null,
        p75Cls: null,
        rageclicks24h: 0,
        deadClicks24h: 0,
        exceptions24h: 0,
      });
    }
  }

  siteRows.sort(
    (a, b) =>
      b.pageviewsWindow - a.pageviewsWindow ||
      b.uniqueVisitorsWindow - a.uniqueVisitorsWindow ||
      a.siteKey.localeCompare(b.siteKey),
  );

  const totalsRow = totalsRes.rows[0];
  return {
    windowDays: days,
    generatedAt: now.toISOString(),
    totals: {
      events24h: toNumber(totalsRow?.events_24h),
      eventsWindow: toNumber(totalsRow?.events_window),
      pageviews24h: toNumber(totalsRow?.pageviews_24h),
      pageviewsWindow: toNumber(totalsRow?.pageviews_window),
      uniqueVisitors24h: toNumber(totalsRow?.visitors_24h),
      uniqueVisitorsWindow: toNumber(totalsRow?.visitors_window),
      sessionsWindow: toNumber(totalsRow?.sessions_window),
      rageclicks24h: toNumber(totalsRow?.rageclicks_24h),
      deadClicks24h: toNumber(totalsRow?.dead_clicks_24h),
      exceptions24h: toNumber(totalsRow?.exceptions_24h),
    },
    dailyBuckets: buckets,
    sites: siteRows,
    topPages: topPagesRes.rows.map((r) => ({
      siteKey: r.site_key,
      host: r.host,
      pathname: r.pathname,
      pageviews: toNumber(r.pageviews),
      uniqueVisitors: toNumber(r.visitors),
    })),
    topReferrers: topRefsRes.rows.map((r) => ({
      domain: r.domain,
      pageviews: toNumber(r.pageviews),
      uniqueVisitors: toNumber(r.visitors),
    })),
  };
}

export async function prismaGetWebsiteBreakdowns(
  pool: Pool,
  options: {
    readonly days: number;
    readonly siteKey: string | undefined;
    readonly stage: string;
    readonly now: Date;
  },
): Promise<WebsiteBreakdownTables> {
  const start = new Date(options.now.getTime() - options.days * DAY_MS);
  const pb = new SqlParamBuilder();
  const where = pb.buildBaseWhere({
    start,
    end: options.now,
    siteKey: options.siteKey,
    stage: options.stage,
  });

  const [locRes, browserRes] = await Promise.all([
    pool.query<{ country_code: string; visitors: string; pageviews: string }>(
      `SELECT
         COALESCE("country_code", 'Unknown') AS country_code,
         COUNT(DISTINCT "person_id") AS visitors,
         COUNT(*) AS pageviews
       FROM "resolved_events"
       WHERE ${where} AND "event" = '$pageview'
       GROUP BY country_code
       ORDER BY visitors DESC
       LIMIT 25`,
      pb.values,
    ),
    pool.query<{
      browser: string;
      os: string;
      device_type: string;
      visitors: string;
      pageviews: string;
    }>(
      `SELECT
         COALESCE("browser", 'Unknown') AS browser,
         COALESCE("os", 'Unknown') AS os,
         COALESCE("device_type", 'desktop') AS device_type,
         COUNT(DISTINCT "person_id") AS visitors,
         COUNT(*) AS pageviews
       FROM "resolved_events"
       WHERE ${where} AND "event" = '$pageview'
       GROUP BY browser, os, device_type
       ORDER BY visitors DESC
       LIMIT 25`,
      pb.values,
    ),
  ]);

  const locations: Readonly<Record<string, DashboardTableCell>>[] =
    locRes.rows.map((r) => ({
      countryCode: r.country_code,
      visitors: toNumber(r.visitors),
      pageviews: toNumber(r.pageviews),
    }));
  const browsers: Readonly<Record<string, DashboardTableCell>>[] =
    browserRes.rows.map((r) => ({
      browser: r.browser,
      os: r.os,
      deviceType: r.device_type,
      visitors: toNumber(r.visitors),
      pageviews: toNumber(r.pageviews),
    }));
  return { locations, browsers };
}
