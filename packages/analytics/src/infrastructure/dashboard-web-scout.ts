import { AI_REFERRER_PROVIDERS } from "#domain/ai-referrers.ts";
import type { PropertyFilter, StageFilter } from "#shared/contract.ts";
import type { DashboardTile } from "#shared/dashboards.ts";
import type { AnalyticsRepository } from "./repository.ts";

const GEMINI_SPEC = AI_REFERRER_PROVIDERS.find((p) => p.id === "gemini");
if (GEMINI_SPEC === undefined) {
  throw new Error("Missing gemini provider in AI_REFERRER_PROVIDERS");
}
const GEMINI_EXCLUSION_FILTERS: readonly PropertyFilter[] = [
  ...GEMINI_SPEC.domains.map((value) => ({
    key: "referrer_domain",
    operator: "neq_ci" as const,
    value,
  })),
  ...GEMINI_SPEC.utmSources.map((value) => ({
    key: "utm_source",
    operator: "neq_ci" as const,
    value,
  })),
];

export async function buildWebsiteMetricsTiles(options: {
  readonly repo: AnalyticsRepository;
  readonly days: number;
  readonly siteKey: string | undefined;
  readonly stage: StageFilter;
  readonly now: Date;
}): Promise<DashboardTile[]> {
  const { repo, days, siteKey, stage, now } = options;
  const [
    uniqueTotal,
    visitorsBySite,
    organicSearch,
    aiReferrals,
    overview,
    breakdowns,
  ] = await Promise.all([
    repo.getTrends(
      {
        days,
        siteKey,
        stage,
        interval: "day",
        timezone: "UTC",
        filters: [],
        series: [
          {
            event: "$pageview",
            label: "Unique Visitors",
            math: "dau",
            filters: [],
          },
        ],
      },
      now,
    ),
    repo.getTrends(
      {
        days,
        siteKey,
        stage,
        interval: "day",
        timezone: "UTC",
        breakdown: "site_key",
        filters: [],
        series: [
          {
            event: "$pageview",
            label: "Visitors by Site",
            math: "dau",
            filters: [],
          },
        ],
      },
      now,
    ),
    repo.getTrends(
      {
        days,
        siteKey,
        stage,
        interval: "day",
        timezone: "UTC",
        filters: [
          { key: "referrer_domain", operator: "contains", value: "google" },
          ...GEMINI_EXCLUSION_FILTERS,
        ],
        series: [
          {
            event: "$pageview",
            label: "Organic Google Visitors",
            math: "dau",
            filters: [],
          },
        ],
      },
      now,
    ),
    repo.getAiReferrals({ days, siteKey, stage, limit: 20 }, now),
    repo.getOverview({ days: Math.min(days, 90), stage }, now),
    repo.getWebsiteBreakdowns(days, siteKey, stage, now),
  ]);

  return [
    {
      id: "unique_visitors_total",
      title: "Website Unique Users (Total)",
      description: "Daily unique visitors across tracked sites.",
      kind: "trend",
      display: "line",
      data: uniqueTotal,
    },
    {
      id: "visitors_by_site",
      title: "Website Unique Users (By Site)",
      description: "Daily unique visitors broken down by site_key.",
      kind: "trend",
      display: "stacked_bar",
      data: visitorsBySite,
    },
    {
      id: "organic_seo_visitors",
      title: "Organic SEO Unique Users (Google)",
      description:
        "Daily unique visitors arriving from Google Search (excluding Gemini referrals).",
      kind: "trend",
      display: "line",
      data: organicSearch,
    },
    {
      id: "ai_referrals",
      title: "AI Referrals",
      description:
        "Pageviews, unique visitors, and sessions attributed to AI assistants via referrer domain or utm_source.",
      kind: "table",
      columns: [
        "provider",
        "label",
        "pageviews",
        "uniqueVisitors",
        "sessions",
        "matchedByReferrer",
        "matchedByUtm",
      ],
      rows: aiReferrals.byProvider.map((p) => ({
        provider: p.provider,
        label: p.label,
        pageviews: p.pageviews,
        uniqueVisitors: p.uniqueVisitors,
        sessions: p.sessions,
        matchedByReferrer: p.matchedByReferrer,
        matchedByUtm: p.matchedByUtm,
      })),
    },
    {
      id: "top_pages",
      title: "Top Website Pages",
      description: "Most visited pages across tracked sites.",
      kind: "table",
      columns: ["siteKey", "host", "pathname", "pageviews", "uniqueVisitors"],
      rows: overview.topPages
        .filter((p) => siteKey === undefined || p.siteKey === siteKey)
        .map((p) => ({
          siteKey: p.siteKey,
          host: p.host,
          pathname: p.pathname,
          pageviews: p.pageviews,
          uniqueVisitors: p.uniqueVisitors,
        })),
    },
    {
      id: "visitors_by_location",
      title: "Website Users by Location",
      description: "Unique visitors and pageviews by Cloudflare country code.",
      kind: "table",
      columns: ["countryCode", "visitors", "pageviews"],
      rows: breakdowns.locations.map((r) => ({ ...r })),
    },
    {
      id: "browsers_and_devices",
      title: "Browsers & Devices",
      description: "Traffic distribution by browser, OS, and device type.",
      kind: "table",
      columns: ["browser", "os", "deviceType", "visitors", "pageviews"],
      rows: breakdowns.browsers.map((r) => ({ ...r })),
    },
  ];
}

export async function buildPaidAcquisitionTiles(
  repo: AnalyticsRepository,
  days: number,
  stage: StageFilter,
  now: Date,
): Promise<DashboardTile[]> {
  const [attribution, paidFunnel] = await Promise.all([
    repo.getPinterestAttribution({ days }, now),
    repo.getFunnel(
      {
        days,
        stage,
        siteKey: "scout-prod",
        entityKey: "person",
        windowMinutes: 60 * 24 * 14,
        filters: [
          { key: "utm_source", operator: "exact_ci", value: "pinterest" },
        ],
        steps: [
          { event: "$pageview", label: "Landing Pageview", filters: [] },
          { event: "get_started_click", label: "Get Started CTA", filters: [] },
        ],
      },
      now,
    ),
  ]);

  if (
    !attribution.summary.trafficAvailable ||
    attribution.daily.some((day) => !day.trafficAvailable)
  ) {
    throw new Error(
      "Unfiltered Pinterest attribution must have session counts",
    );
  }
  const buckets = attribution.daily.map((d) => d.day);
  return [
    {
      id: "paid_summary",
      title: "Pinterest Traffic Summary",
      description:
        "Pinterest-tagged traffic across tracked production sites. Guild installs cannot currently be attributed to these visits.",
      kind: "stat",
      items: [
        {
          label: "Pinterest-tagged Sessions (All Sites)",
          value: attribution.summary.sessions,
        },
        {
          label: "Pinterest-tagged Get Started Clicks",
          value: attribution.summary.getStartedClicks,
        },
      ],
    },
    {
      id: "scout_pinterest_install_events",
      title: "Self-reported Scout Pinterest Install Events",
      description:
        "Unverified public-ingest events in production; coverage is incomplete. This is not a historical install total or campaign attribution.",
      kind: "table",
      columns: ["events"],
      rows: [
        { events: attribution.observedScoutPinterestInstalls?.total ?? null },
      ],
    },
    {
      id: "daily_pinterest_traffic",
      title: "Daily Pinterest-tagged Traffic",
      description:
        "Daily Pinterest-tagged sessions and Get Started clicks across tracked production sites.",
      kind: "trend",
      display: "line",
      data: {
        interval: "day",
        buckets,
        series: [
          {
            label: "Sessions",
            event: "$pageview",
            breakdownValue: null,
            values: attribution.daily.map((d) => d.sessions),
            total: attribution.summary.sessions,
          },
          {
            label: "Get Started Clicks",
            event: "get_started_click",
            breakdownValue: null,
            values: attribution.daily.map((d) => d.getStartedClicks),
            total: attribution.summary.getStartedClicks,
          },
        ],
      },
    },
    {
      id: "paid_funnel",
      title: "Scout Pinterest Landing Funnel",
      description:
        "Scout pageviews and Get Started clicks with a Pinterest source, matched by person within 14 days for the selected stage. Guild installs cannot currently be attributed to these visits.",
      kind: "funnel",
      data: paidFunnel,
    },
  ];
}
