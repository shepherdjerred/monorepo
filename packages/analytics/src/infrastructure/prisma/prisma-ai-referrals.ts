import type { Pool } from "pg";
import {
  AI_REFERRER_PROVIDERS,
  getAiReferrerLabel,
} from "#domain/ai-referrers.ts";
import type { AiReferralsInput, AiReferralsOutput } from "#shared/contract.ts";
import { SqlParamBuilder, toNumber } from "./prisma-sql-helpers.ts";
import { utcDayStrings } from "#infrastructure/time-helpers.ts";

function buildDomainCaseExpr(pb: SqlParamBuilder): string {
  const branches: string[] = [];
  for (const spec of AI_REFERRER_PROVIDERS) {
    const predicates = spec.domains.map((domain) => {
      const exactParam = pb.add(domain);
      const suffix = `.${domain}`;
      const suffixParam = pb.add(suffix);
      return `(norm_domain = ${exactParam} OR RIGHT(norm_domain, ${String(suffix.length)}) = ${suffixParam})`;
    });
    const idParam = pb.add(spec.id);
    branches.push(`WHEN ${predicates.join(" OR ")} THEN ${idParam}`);
  }
  return `CASE ${branches.join(" ")} ELSE NULL END`;
}

function buildUtmCaseExpr(pb: SqlParamBuilder): string {
  const branches: string[] = [];
  for (const spec of AI_REFERRER_PROVIDERS) {
    if (spec.utmSources.length === 0) continue;
    const utmParams = spec.utmSources.map((utm) => pb.add(utm));
    const idParam = pb.add(spec.id);
    branches.push(`WHEN norm_utm IN (${utmParams.join(", ")}) THEN ${idParam}`);
  }
  return branches.length === 0
    ? "CAST(NULL AS TEXT)"
    : `CASE ${branches.join(" ")} ELSE NULL END`;
}

function buildAiEventsCte(options: {
  readonly start: Date;
  readonly end: Date;
  readonly siteKey: string | undefined;
  readonly stage: string;
}): { readonly cteSql: string; readonly pb: SqlParamBuilder } {
  const pb = new SqlParamBuilder();
  const where = pb.buildBaseWhere({
    start: options.start,
    end: options.end,
    siteKey: options.siteKey,
    stage: options.stage,
  });
  const domainCase = buildDomainCaseExpr(pb);
  const utmCase = buildUtmCaseExpr(pb);

  const cteSql = `
    WITH base_pageviews AS (
      SELECT
        "site_key",
        COALESCE("host", "site_key") AS host,
        COALESCE("pathname", '/') AS pathname,
        "person_id",
        "session_id",
        to_char("occurred_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
        regexp_replace(
          regexp_replace(LOWER(TRIM(COALESCE("referrer_domain", ''))), ':[0-9]+$', ''),
          '^www\\.',
          ''
        ) AS norm_domain,
        LOWER(TRIM(COALESCE("utm_source", ''))) AS norm_utm
      FROM "resolved_events"
      WHERE ${where} AND "event" = '$pageview'
    ),
    classified AS (
      SELECT
        "site_key",
        host,
        pathname,
        "person_id",
        "session_id",
        day,
        ${domainCase} AS domain_provider,
        ${utmCase} AS utm_provider
      FROM base_pageviews
    ),
    ai_events AS (
      SELECT
        "site_key",
        host,
        pathname,
        "person_id",
        "session_id",
        day,
        COALESCE(domain_provider, utm_provider) AS provider,
        (domain_provider IS NOT NULL) AS matched_by_referrer,
        (utm_provider IS NOT NULL AND (domain_provider IS NULL OR domain_provider = utm_provider)) AS matched_by_utm
      FROM classified
      WHERE domain_provider IS NOT NULL OR utm_provider IS NOT NULL
    )
  `;
  return { cteSql, pb };
}

export async function prismaGetAiReferrals(
  pool: Pool,
  input: AiReferralsInput,
  now = new Date(),
): Promise<AiReferralsOutput> {
  const buckets = utcDayStrings(input.days, now);
  const start = new Date(
    `${buckets[0] ?? now.toISOString().slice(0, 10)}T00:00:00.000Z`,
  );
  const cteOpts = {
    start,
    end: now,
    siteKey: input.siteKey,
    stage: input.stage,
  };

  const summaryCte = buildAiEventsCte(cteOpts);
  const providerCte = buildAiEventsCte(cteOpts);
  const siteCte = buildAiEventsCte(cteOpts);
  const pagesCte = buildAiEventsCte(cteOpts);
  const dailyCte = buildAiEventsCte(cteOpts);
  const pagesLimitParam = pagesCte.pb.add(input.limit);

  const [summaryRes, providerRes, siteRes, pagesRes, dailyRes] =
    await Promise.all([
      pool.query<{
        total_pageviews: string;
        ai_pageviews: string;
        unique_visitors: string;
        sessions: string;
      }>(
        `${summaryCte.cteSql}
         SELECT
           (SELECT COUNT(*) FROM base_pageviews) AS total_pageviews,
           COUNT(*) AS ai_pageviews,
           COUNT(DISTINCT "person_id") AS unique_visitors,
           COUNT(DISTINCT "session_id") FILTER (WHERE "session_id" IS NOT NULL) AS sessions
         FROM ai_events`,
        summaryCte.pb.values,
      ),
      pool.query<{
        provider: string;
        pageviews: string;
        unique_visitors: string;
        sessions: string;
        matched_by_referrer: string;
        matched_by_utm: string;
      }>(
        `${providerCte.cteSql}
         SELECT
           provider,
           COUNT(*) AS pageviews,
           COUNT(DISTINCT "person_id") AS unique_visitors,
           COUNT(DISTINCT "session_id") FILTER (WHERE "session_id" IS NOT NULL) AS sessions,
           COUNT(*) FILTER (WHERE matched_by_referrer) AS matched_by_referrer,
           COUNT(*) FILTER (WHERE matched_by_utm) AS matched_by_utm
         FROM ai_events
         GROUP BY provider
         ORDER BY pageviews DESC, unique_visitors DESC, provider ASC`,
        providerCte.pb.values,
      ),
      pool.query<{
        site_key: string;
        pageviews: string;
        unique_visitors: string;
        sessions: string;
        top_provider: string | null;
      }>(
        `${siteCte.cteSql}
         SELECT
           s."site_key",
           s.pageviews,
           s.unique_visitors,
           s.sessions,
           tp.provider AS top_provider
         FROM (
           SELECT
             "site_key",
             COUNT(*) AS pageviews,
             COUNT(DISTINCT "person_id") AS unique_visitors,
             COUNT(DISTINCT "session_id") FILTER (WHERE "session_id" IS NOT NULL) AS sessions
           FROM ai_events
           GROUP BY "site_key"
         ) s
         LEFT JOIN (
           SELECT DISTINCT ON ("site_key")
             "site_key",
             provider
           FROM (
             SELECT "site_key", provider, COUNT(*) AS pv
             FROM ai_events
             GROUP BY "site_key", provider
           ) sp
           ORDER BY "site_key", pv DESC, provider ASC
         ) tp ON tp."site_key" = s."site_key"
         ORDER BY s.pageviews DESC, s.unique_visitors DESC, s."site_key" ASC`,
        siteCte.pb.values,
      ),
      pool.query<{
        site_key: string;
        host: string;
        pathname: string;
        provider: string;
        pageviews: string;
        unique_visitors: string;
      }>(
        `${pagesCte.cteSql}
         SELECT
           "site_key",
           host,
           pathname,
           provider,
           COUNT(*) AS pageviews,
           COUNT(DISTINCT "person_id") AS unique_visitors
         FROM ai_events
         GROUP BY "site_key", host, pathname, provider
         ORDER BY pageviews DESC, unique_visitors DESC, "site_key" ASC, pathname ASC, provider ASC
         LIMIT ${pagesLimitParam}`,
        pagesCte.pb.values,
      ),
      pool.query<{
        day: string;
        pageviews: string;
        unique_visitors: string;
      }>(
        `${dailyCte.cteSql}
         SELECT
           day,
           COUNT(*) AS pageviews,
           COUNT(DISTINCT "person_id") AS unique_visitors
         FROM ai_events
         GROUP BY day
         ORDER BY day ASC`,
        dailyCte.pb.values,
      ),
    ]);

  const summaryRow = summaryRes.rows[0];
  const aiPageviews = toNumber(summaryRow?.ai_pageviews);
  const totalPageviews = toNumber(summaryRow?.total_pageviews);
  const sharePercent =
    totalPageviews > 0
      ? Math.round((aiPageviews / totalPageviews) * 10_000) / 100
      : 0;

  const dailyMap = new Map(
    dailyRes.rows.map((r) => [
      r.day,
      {
        pageviews: toNumber(r.pageviews),
        uniqueVisitors: toNumber(r.unique_visitors),
      },
    ]),
  );

  return {
    windowDays: input.days,
    generatedAt: now.toISOString(),
    summary: {
      pageviews: aiPageviews,
      uniqueVisitors: toNumber(summaryRow?.unique_visitors),
      sessions: toNumber(summaryRow?.sessions),
      totalPageviews,
      sharePercent,
    },
    byProvider: providerRes.rows.map((r) => ({
      provider: r.provider,
      label: getAiReferrerLabel(r.provider),
      pageviews: toNumber(r.pageviews),
      uniqueVisitors: toNumber(r.unique_visitors),
      sessions: toNumber(r.sessions),
      matchedByReferrer: toNumber(r.matched_by_referrer),
      matchedByUtm: toNumber(r.matched_by_utm),
    })),
    bySite: siteRes.rows.map((r) => ({
      siteKey: r.site_key,
      pageviews: toNumber(r.pageviews),
      uniqueVisitors: toNumber(r.unique_visitors),
      sessions: toNumber(r.sessions),
      topProvider: r.top_provider,
    })),
    topLandingPages: pagesRes.rows.map((r) => ({
      siteKey: r.site_key,
      host: r.host,
      pathname: r.pathname,
      provider: r.provider,
      pageviews: toNumber(r.pageviews),
      uniqueVisitors: toNumber(r.unique_visitors),
    })),
    daily: buckets.map((day) => {
      const entry = dailyMap.get(day);
      return {
        day,
        pageviews: entry?.pageviews ?? 0,
        uniqueVisitors: entry?.uniqueVisitors ?? 0,
      };
    }),
  };
}
