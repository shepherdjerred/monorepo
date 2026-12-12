import type { Pool } from "pg";
import type {
  PinterestAttributionInput,
  PinterestAttributionOutput,
} from "#shared/ingest-contract.ts";
import { toDateOnlyString, toNumber } from "./prisma-sql-helpers.ts";
import { utcDayStrings } from "#infrastructure/time-helpers.ts";

export async function prismaGetPinterestAttribution(
  pool: Pool,
  input: PinterestAttributionInput,
  now = new Date(),
): Promise<PinterestAttributionOutput> {
  const days = utcDayStrings(input.days, now);
  const startDay = days[0] ?? now.toISOString().slice(0, 10);
  const start = new Date(`${startDay}T00:00:00.000Z`);
  const campaignFilter =
    input.campaignId === undefined ? "" : `AND e."entity_id" = $3`;
  const metricParams =
    input.campaignId === undefined
      ? [startDay, now]
      : [startDay, now, input.campaignId];
  const eventParams: unknown[] = [start, now];
  const eventSiteFilter =
    input.siteKey === undefined
      ? ""
      : `AND "site_key" = $${String(eventParams.push(input.siteKey))}`;
  const eventCampaignFilter =
    input.campaignId === undefined
      ? ""
      : `AND EXISTS (SELECT 1 FROM "pinterest_entities" pe WHERE pe."entity_type" = 'campaign' AND pe."entity_id" = $${String(eventParams.push(input.campaignId))} AND pe."utm_campaign" = "resolved_events"."utm_campaign")`;

  const [
    campaignsRes,
    dailyMetricsRes,
    utmEventsRes,
    dailyEventsRes,
    totalEventsRes,
    observedInstallsRes,
  ] = await Promise.all([
    pool.query<{
      entity_id: string;
      name: string;
      status: string;
      utm_campaign: string | null;
      impressions: string;
      clicks: string;
      outbound_clicks: string;
      spend_micros: string;
      conversions: string;
    }>(
      `SELECT
           e."entity_id",
           e."name",
           e."status",
           e."utm_campaign",
           COALESCE(SUM(m."impressions"), 0) AS impressions,
           COALESCE(SUM(m."clicks"), 0) AS clicks,
           COALESCE(SUM(m."outbound_clicks"), 0) AS outbound_clicks,
           COALESCE(SUM(m."spend_micros"), 0) AS spend_micros,
           COALESCE(SUM(m."conversions"), 0) AS conversions
         FROM "pinterest_entities" e
         LEFT JOIN "pinterest_daily_metrics" m
           ON m."entity_type" = e."entity_type"
           AND m."entity_id" = e."entity_id"
           AND m."day" >= $1::date
           AND m."day" <= ($2::timestamptz AT TIME ZONE 'UTC')::date
         WHERE e."entity_type" = 'campaign' ${campaignFilter}
         GROUP BY e."entity_id", e."name", e."status", e."utm_campaign"
         ORDER BY spend_micros DESC`,
      metricParams,
    ),
    pool.query<{
      day: Date | string;
      impressions: string;
      clicks: string;
      outbound_clicks: string;
      spend_micros: string;
    }>(
      `SELECT
           m."day",
           SUM(m."impressions") AS impressions,
           SUM(m."clicks") AS clicks,
           SUM(m."outbound_clicks") AS outbound_clicks,
           SUM(m."spend_micros") AS spend_micros
         FROM "pinterest_daily_metrics" m
         INNER JOIN "pinterest_entities" e
           ON e."entity_type" = m."entity_type" AND e."entity_id" = m."entity_id"
         WHERE m."entity_type" = 'campaign'
           AND m."day" >= $1::date
           AND m."day" <= ($2::timestamptz AT TIME ZONE 'UTC')::date
           ${campaignFilter}
         GROUP BY m."day"
         ORDER BY m."day" ASC`,
      metricParams,
    ),
    pool.query<{
      utm_campaign: string;
      sessions: string;
      pageviews: string;
      get_started_clicks: string;
    }>(
      `SELECT
           "utm_campaign",
           COUNT(DISTINCT "session_id") FILTER (WHERE "session_id" IS NOT NULL) AS sessions,
           COUNT(*) FILTER (WHERE "event" = '$pageview') AS pageviews,
           COUNT(*) FILTER (WHERE "event" = 'get_started_click') AS get_started_clicks
         FROM "resolved_events"
         WHERE "occurred_at" >= $1 AND "occurred_at" <= $2
           AND "stage" = 'prod'
           AND LOWER(TRIM("utm_source")) = 'pinterest'
           ${eventSiteFilter} ${eventCampaignFilter}
           AND "utm_campaign" IS NOT NULL
         GROUP BY "utm_campaign"`,
      eventParams,
    ),
    pool.query<{
      day: string;
      sessions: string;
      get_started_clicks: string;
    }>(
      `SELECT
           to_char("occurred_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
           COUNT(DISTINCT "session_id") FILTER (WHERE "session_id" IS NOT NULL) AS sessions,
           COUNT(*) FILTER (WHERE "event" = 'get_started_click') AS get_started_clicks
         FROM "resolved_events"
         WHERE "occurred_at" >= $1 AND "occurred_at" <= $2
           AND "stage" = 'prod'
           AND LOWER(TRIM("utm_source")) = 'pinterest'
           ${eventSiteFilter} ${eventCampaignFilter}
         GROUP BY day`,
      eventParams,
    ),
    pool.query<{ sessions: string; get_started_clicks: string }>(
      `SELECT COUNT(DISTINCT "session_id") AS sessions,
           COUNT(*) FILTER (WHERE "event" = 'get_started_click') AS get_started_clicks
         FROM "resolved_events"
         WHERE "occurred_at" >= $1 AND "occurred_at" <= $2
           AND "stage" = 'prod' AND LOWER(TRIM("utm_source")) = 'pinterest'
           ${eventSiteFilter} ${eventCampaignFilter}`,
      eventParams,
    ),
    pool.query<{ installs: string }>(
      `SELECT COUNT(*) AS installs
         FROM "resolved_events"
         WHERE "occurred_at" >= $1 AND "occurred_at" <= $2
           AND "stage" = 'prod' AND "site_key" = 'scout-prod'
           AND "source" = 'scout-backend'
           AND "event" = 'guild_install_attributed'
           AND "utm_source" = 'pinterest'
           AND "properties"->'pinterest_attribution_version' = '1'::jsonb
           ${eventSiteFilter} ${eventCampaignFilter}
         `,
      eventParams,
    ),
  ]);

  const utmMap = new Map(
    utmEventsRes.rows.map((r) => [
      r.utm_campaign,
      {
        sessions: toNumber(r.sessions),
        pageviews: toNumber(r.pageviews),
        getStartedClicks: toNumber(r.get_started_clicks),
      },
    ]),
  );

  const campaigns = campaignsRes.rows.map((r) => {
    const impressions = toNumber(r.impressions);
    const clicks = toNumber(r.clicks);
    const outboundClicks = toNumber(r.outbound_clicks);
    const spendUsd = toNumber(r.spend_micros) / 1_000_000;
    const attr =
      r.utm_campaign === null ? undefined : utmMap.get(r.utm_campaign);
    return {
      entityId: r.entity_id,
      name: r.name,
      status: r.status,
      utmCampaign: r.utm_campaign,
      impressions,
      clicks,
      outboundClicks,
      spendUsd,
      conversions: toNumber(r.conversions),
      ctr: impressions === 0 ? null : clicks / impressions,
      cpcUsd: clicks === 0 ? null : spendUsd / clicks,
      sessions: attr?.sessions ?? 0,
      pageviews: attr?.pageviews ?? 0,
      getStartedClicks: attr?.getStartedClicks ?? 0,
      trafficAvailable: r.utm_campaign !== null,
      guildInstalls: 0,
      costPerInstallUsd: null,
    };
  });

  const dailyAdMap = new Map(
    dailyMetricsRes.rows.map((r) => [toDateOnlyString(r.day), r]),
  );
  const dailyEvMap = new Map(dailyEventsRes.rows.map((r) => [r.day, r]));
  const totalClicks = campaigns.reduce((s, r) => s + r.clicks, 0);
  const totalSpendUsd = campaigns.reduce((s, r) => s + r.spendUsd, 0);
  const totals = totalEventsRes.rows[0];
  const hasCampaignMapping =
    input.campaignId === undefined ||
    campaigns.some((campaign) => campaign.utmCampaign !== null);

  return {
    windowDays: input.days,
    adMetricsScope: input.campaignId === undefined ? "account" : "campaign",
    trafficSiteKey: input.siteKey ?? null,
    installAttributionAvailable: false,
    observedScoutPinterestInstalls:
      input.campaignId === undefined
        ? {
            total: toNumber(observedInstallsRes.rows[0]?.installs),
          }
        : null,
    summary: {
      impressions: campaigns.reduce((s, r) => s + r.impressions, 0),
      clicks: totalClicks,
      outboundClicks: campaigns.reduce((s, r) => s + r.outboundClicks, 0),
      spendUsd: totalSpendUsd,
      sessions: toNumber(totals?.sessions),
      getStartedClicks: toNumber(totals?.get_started_clicks),
      trafficAvailable: hasCampaignMapping,
      guildInstalls: 0,
      blendedCpcUsd: totalClicks === 0 ? null : totalSpendUsd / totalClicks,
      blendedCpiUsd: null,
    },
    campaigns,
    daily: days.map((day) => {
      const ad = dailyAdMap.get(day);
      const ev = dailyEvMap.get(day);
      return {
        day,
        impressions: toNumber(ad?.impressions),
        clicks: toNumber(ad?.clicks),
        outboundClicks: toNumber(ad?.outbound_clicks),
        spendUsd: toNumber(ad?.spend_micros) / 1_000_000,
        sessions: toNumber(ev?.sessions),
        getStartedClicks: toNumber(ev?.get_started_clicks),
        trafficAvailable: hasCampaignMapping,
        guildInstalls: 0,
      };
    }),
  };
}
