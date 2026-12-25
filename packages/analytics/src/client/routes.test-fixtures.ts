import type { AnalyticsFacet } from "@shepherdjerred/ops-model/facets.ts";
import type {
  FrictionOutput,
  FunnelOutput,
  LiveEventsOutput,
  OverviewOutput,
  RetentionOutput,
  SchemaOutput,
  SessionTimelineOutput,
  SitesOutput,
  TrendsOutput,
} from "#shared/contract.ts";

export const MOCK_SITES: SitesOutput = {
  sites: [
    {
      siteKey: "sjer-red",
      hostname: "sjer.red",
      aliases: [],
      enabled: true,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
    {
      siteKey: "scout-web",
      hostname: "scout.sjer.red",
      aliases: [],
      enabled: true,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  ],
};

export const MOCK_OVERVIEW: OverviewOutput = {
  windowDays: 7,
  generatedAt: "2026-04-10T12:00:00.000Z",
  totals: {
    events24h: 1240,
    eventsWindow: 8920,
    pageviews24h: 620,
    pageviewsWindow: 4310,
    uniqueVisitors24h: 215,
    uniqueVisitorsWindow: 980,
    sessionsWindow: 1410,
    rageclicks24h: 3,
    deadClicks24h: 7,
    exceptions24h: 1,
  },
  dailyBuckets: ["2026-04-08", "2026-04-09", "2026-04-10"],
  sites: [
    {
      siteKey: "sjer-red",
      hostname: "sjer.red",
      pageviews24h: 410,
      pageviewsWindow: 2800,
      uniqueVisitors24h: 140,
      uniqueVisitorsWindow: 650,
      sessionsWindow: 920,
      dailySeries: [320, 390, 410],
      p75LcpMs: 1850,
      p75InpMs: 110,
      p75Cls: 0.04,
      rageclicks24h: 1,
      deadClicks24h: 2,
      exceptions24h: 0,
    },
    {
      siteKey: "scout-web",
      hostname: "scout.sjer.red",
      pageviews24h: 210,
      pageviewsWindow: 1510,
      uniqueVisitors24h: 75,
      uniqueVisitorsWindow: 330,
      sessionsWindow: 490,
      dailySeries: [180, 200, 210],
      p75LcpMs: 4250,
      p75InpMs: 280,
      p75Cls: 0.14,
      rageclicks24h: 2,
      deadClicks24h: 5,
      exceptions24h: 1,
    },
  ],
  topPages: [
    {
      siteKey: "sjer-red",
      host: "sjer.red",
      pathname: "/blog/homelab",
      pageviews: 920,
      uniqueVisitors: 412,
    },
  ],
  topReferrers: [
    { domain: "news.ycombinator.com", pageviews: 510, uniqueVisitors: 290 },
  ],
};

export const MOCK_FACET: AnalyticsFacet = {
  totalPageviews24h: 620,
  totalDau24h: 215,
  totalWau7d: 980,
  totalExceptions24h: 1,
  sites: [
    {
      siteKey: "sjer-red",
      host: "sjer.red",
      pageviews24h: 410,
      dau24h: 140,
      wau7d: 650,
      dailySeries7d: [320, 390, 410],
      p75LcpMs: 1850,
      p75InpMs: 110,
      exceptions24h: 0,
      rageclicks24h: 1,
    },
  ],
  topPages: [{ host: "sjer.red", path: "/blog/homelab", pageviews24h: 120 }],
  topReferrers: [{ referrer: "news.ycombinator.com", pageviews24h: 85 }],
  funnels: [
    {
      id: "scout",
      name: "Scout Onboarding & Delivery",
      steps: [
        { label: "Guild Installed", count24h: 4, count7d: 19 },
        { label: "First Subscription", count24h: 3, count7d: 14 },
      ],
    },
  ],
};

export const MOCK_TRENDS: TrendsOutput = {
  interval: "day",
  buckets: ["2026-04-08", "2026-04-09", "2026-04-10"],
  series: [
    {
      label: "Pageviews",
      event: "$pageview",
      breakdownValue: null,
      values: [500, 590, 620],
      total: 1710,
    },
  ],
};

export const MOCK_FUNNEL: FunnelOutput = {
  windowMinutes: 60 * 24 * 14,
  overallConversionRate: 0.25,
  steps: [
    {
      index: 0,
      event: "$pageview",
      label: "Landing Pageview",
      count: 200,
      conversionRateFromStart: 1,
      conversionRateFromPrevious: 1,
      medianSecondsFromPrevious: null,
    },
    {
      index: 1,
      event: "get_started_click",
      label: "Get Started CTA",
      count: 80,
      conversionRateFromStart: 0.4,
      conversionRateFromPrevious: 0.4,
      medianSecondsFromPrevious: 42,
    },
    {
      index: 2,
      event: "guild_installed",
      label: "Guild Installed",
      count: 50,
      conversionRateFromStart: 0.25,
      conversionRateFromPrevious: 0.625,
      medianSecondsFromPrevious: 185,
    },
  ],
};

export const MOCK_RETENTION: RetentionOutput = {
  period: "week",
  timezone: "UTC",
  periods: 4,
  cohorts: [
    {
      cohortStart: "2026-03-23",
      cohortSize: 100,
      counts: [100, 62, 48, 39],
      rates: [1, 0.62, 0.48, 0.39],
    },
  ],
};

export const MOCK_SCHEMA: SchemaOutput = {
  windowDays: 90,
  events: [
    {
      event: "$pageview",
      count: 4310,
      lastSeenAt: "2026-04-10T12:00:00.000Z",
      sources: ["web"],
      siteKeys: ["sjer-red", "scout-web"],
      propertyKeys: ["pathname"],
    },
    {
      event: "get_started_click",
      count: 140,
      lastSeenAt: "2026-04-10T11:50:00.000Z",
      sources: ["web"],
      siteKeys: ["scout-web"],
      propertyKeys: ["placement"],
    },
  ],
};

export const MOCK_FRICTION: FrictionOutput = {
  windowDays: 7,
  totals: { rageclicks: 5, deadClicks: 11, affectedSessions: 9 },
  hotspots: [
    {
      siteKey: "scout-web",
      host: "scout.sjer.red",
      pathname: "/pricing",
      selector: 'button[role="button"][data-track="cta-pro"]',
      rageclicks: 5,
      deadClicks: 3,
      totalFriction: 8,
      affectedSessions: 6,
      lastSeenAt: "2026-04-10T11:30:00.000Z",
      sampleSessionId: "sess-friction-001",
    },
  ],
};

/** A beta site has clicks in every-stage results and none in prod. */
export const MOCK_SCOUT_BETA_FRICTION: readonly (readonly [
  "all" | "prod",
  FrictionOutput,
])[] = [
  [
    "all",
    {
      ...MOCK_FRICTION,
      hotspots: ["beta.scout.example", "public.scout.example"].flatMap((host) =>
        MOCK_FRICTION.hotspots.map((row) => ({
          ...row,
          siteKey: "scout-beta",
          host,
        })),
      ),
    },
  ],
  [
    "prod",
    {
      windowDays: 7,
      totals: { rageclicks: 0, deadClicks: 0, affectedSessions: 0 },
      hotspots: [],
    },
  ],
];

export const MOCK_SESSION: SessionTimelineOutput = {
  sessionId: "sess-friction-001",
  siteKey: "scout-web",
  host: "scout.sjer.red",
  distinctId: "anon-user-42",
  personId: "person-uuid-42",
  startedAt: "2026-04-10T11:25:00.000Z",
  endedAt: "2026-04-10T11:26:12.000Z",
  durationMs: 72_000,
  countryCode: "US",
  city: "Seattle",
  browser: "Chrome",
  os: "macOS",
  deviceType: "desktop",
  utmSource: "pinterest",
  utmCampaign: "spring-pin",
  referrerDomain: "pinterest.com",
  events: [
    {
      id: "ev-1",
      occurredAt: "2026-04-10T11:25:00.000Z",
      event: "$pageview",
      pathname: "/pricing",
      dwellMs: 12_400,
      maxScrollPct: 68,
      lcpMs: 2100,
      inpMs: 95,
      cls: 0.02,
      fcpMs: 900,
      properties: { pathname: "/pricing" },
    },
    {
      id: "ev-2",
      occurredAt: "2026-04-10T11:25:04.200Z",
      event: "$rageclick",
      pathname: "/pricing",
      dwellMs: null,
      maxScrollPct: null,
      lcpMs: null,
      inpMs: null,
      cls: null,
      fcpMs: null,
      properties: { selector: 'button[data-track="cta-pro"]', clicks: 4 },
    },
  ],
};

export const MOCK_LIVE_EVENTS: LiveEventsOutput = {
  items: [
    {
      id: "live-1",
      occurredAt: "2026-04-10T11:59:00.000Z",
      receivedAt: "2026-04-10T11:59:01.000Z",
      siteKey: "scout-web",
      stage: "prod",
      source: "discord",
      event: "guild_installed",
      distinctId: "guild-998877",
      personId: "person-uuid-99",
      guildId: "998877",
      sessionId: "sess-friction-001",
      host: "scout.sjer.red",
      pathname: "/install",
      referrerDomain: "pinterest.com",
      utmSource: "pinterest",
      utmCampaign: "spring-pin",
      countryCode: "US",
      browser: "Firefox",
      os: "Linux",
      deviceType: "desktop",
      properties: { guild_id: "998877", plan: "free" },
    },
  ],
  nextBefore: null,
};
