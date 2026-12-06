import { afterEach, describe, expect, test, vi } from "vitest";
import { dispatchInsightsSubcommand } from "#handlers/web-insights/insights.ts";
import { evaluateRobotsAiPolicy } from "#lib/seo/ai-robots.ts";
import { emptyLlmsAudit } from "#lib/seo/llms.ts";
import {
  buildInsightsReport,
  resolveInsightsTarget,
} from "#lib/web-insights/report.ts";
import { formatInsightsReportMarkdown } from "#lib/web-insights/report-format.ts";
import type { BuildInsightsReportDeps } from "#lib/web-insights/report-types.ts";
import { captureLogs } from "#test/support/web-insights.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

function createMockSearchClients(): Pick<
  BuildInsightsReportDeps,
  "gsc" | "bing"
> {
  return {
    gsc: {
      listSites: async () => [
        {
          siteUrl: "sc-domain:sjer.red",
          permissionLevel: "siteRestrictedUser",
        },
      ],
      querySearchAnalytics: async (_siteUrl, params) => {
        if (params.dimensions === undefined) {
          return {
            rows: [
              { clicks: 120, impressions: 4000, ctr: 0.03, position: 11.2 },
            ],
          };
        }
        return {
          rows: [
            {
              keys: ["homelab kubernetes"],
              clicks: 50,
              impressions: 800,
              ctr: 0.0625,
              position: 3.1,
            },
            {
              keys: ["cdk8s homelab"],
              clicks: 5,
              impressions: 900,
              ctr: 0.0055,
              position: 9.4,
            },
          ],
        };
      },
      listSitemaps: async () => [],
    },
    bing: {
      getUserSites: async () => [
        { url: "https://sjer.red/", isVerified: true },
      ],
      getRankAndTrafficStats: async () => [
        { date: "2026-04-14", clicks: 18, impressions: 320 },
      ],
      getCrawlStats: async () => [
        {
          date: "2026-04-14",
          crawledPages: 42,
          crawlErrors: 1,
          inIndex: 65,
          inLinks: 200,
          code4xx: 1,
          code5xx: 0,
        },
      ],
      getCrawlIssues: async () => [
        { url: "https://sjer.red/old/", httpCode: 404, issues: 1, inLinks: 2 },
      ],
      getFeeds: async () => [],
    },
  };
}

function createMockEdgeAndSeo(): Pick<
  BuildInsightsReportDeps,
  "edge" | "auditSiteImpl"
> {
  return {
    edge: {
      resolveZone: async () => ({
        id: "zone-1",
        name: "sjer.red",
        status: "active",
        planName: "Free",
        accountId: "acct-1",
      }),
      getHttpSummary: async () => ({
        days: [],
        totals: {
          requests: 15_000,
          cachedRequests: 11_000,
          cacheHitRatio: 0.733,
          pageViews: 4500,
          bytes: 50_000_000,
          threats: 2,
          uniques: 900,
        },
      }),
      getStatusBreakdown: async () => [
        {
          status: 200,
          cacheStatus: "hit",
          requests: 1000,
          bytes: 100,
          share: 0.9,
        },
        {
          status: 404,
          cacheStatus: "miss",
          requests: 50,
          bytes: 10,
          share: 0.05,
        },
        {
          status: 502,
          cacheStatus: "miss",
          requests: 50,
          bytes: 10,
          share: 0.05,
        },
      ],
      getBotTraffic: async () => ({
        entries: [
          {
            botName: "OAI-SearchBot",
            category: "ai-search",
            userAgent: "OAI-SearchBot/1.0",
            status: 200,
            requests: 90,
            bytes: 1000,
          },
          {
            botName: "OAI-SearchBot",
            category: "ai-search",
            userAgent: "OAI-SearchBot/1.0",
            status: 503,
            requests: 10,
            bytes: 100,
          },
          {
            botName: "GPTBot",
            category: "ai-training",
            userAgent: "GPTBot/1.0",
            status: 200,
            requests: 25,
            bytes: 500,
          },
        ],
        byCategory: [],
      }),
    },
    auditSiteImpl: async () => ({
      targetUrl: "https://sjer.red/",
      robots: {
        found: true,
        status: 200,
        blocksAll: false,
        sitemaps: ["https://sjer.red/sitemap-index.xml"],
        aiPolicy: evaluateRobotsAiPolicy("User-agent: *\nAllow: /\n"),
      },
      llms: emptyLlmsAudit(),
      sitemapsChecked: ["https://sjer.red/sitemap-index.xml"],
      urlsDiscovered: 20,
      urlsAudited: 10,
      ogImagesChecked: 10,
      ogImagesBroken: 0,
      jsonLdImagesChecked: 0,
      jsonLdImagesBroken: 0,
      internalLinksChecked: 15,
      internalLinksBroken: 0,
      internalLinkRedirectChains: 0,
      siteIssues: [],
      pages: [],
      summary: { errors: 0, warnings: 0 },
    }),
  };
}

function createMockAnalytics(): BuildInsightsReportDeps["analytics"] {
  return {
    listSites: async () => [
      {
        siteKey: "sjer-red",
        hostname: "sjer.red",
        aliases: ["www.sjer.red"],
        enabled: true,
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      },
    ],
    getOverview: async (days) => ({
      windowDays: days,
      generatedAt: "2026-04-15T12:00:00Z",
      totals: {
        pageviews24h: 100,
        pageviewsWindow: 2500,
        uniqueVisitors24h: 60,
        uniqueVisitorsWindow: 1200,
        sessionsWindow: 1500,
        rageclicks24h: 0,
        deadClicks24h: 1,
        exceptions24h: 0,
        events24h: 150,
        eventsWindow: 4000,
      },
      dailyBuckets: [],
      sites: [
        {
          siteKey: "sjer-red",
          hostname: "sjer.red",
          pageviews24h: 100,
          pageviewsWindow: 2500,
          uniqueVisitors24h: 60,
          uniqueVisitorsWindow: 1200,
          sessionsWindow: 1500,
          rageclicks24h: 0,
          deadClicks24h: 1,
          exceptions24h: 0,
          dailySeries: [],
          p75LcpMs: 1450,
          p75InpMs: 85,
          p75Cls: 0.02,
        },
      ],
      topPages: [
        {
          siteKey: "sjer-red",
          host: "sjer.red",
          pathname: "/",
          pageviews: 800,
          uniqueVisitors: 450,
        },
      ],
      topReferrers: [],
    }),
    getAiReferrals: async (_siteKey, days) => ({
      windowDays: days,
      generatedAt: "2026-04-15T12:00:00Z",
      summary: {
        pageviews: 75,
        uniqueVisitors: 45,
        sessions: 50,
        totalPageviews: 2500,
        sharePercent: 3,
      },
      byProvider: [
        {
          provider: "chatgpt",
          label: "ChatGPT",
          pageviews: 55,
          uniqueVisitors: 35,
          sessions: 40,
          matchedByReferrer: 40,
          matchedByUtm: 15,
        },
      ],
      bySite: [],
      topLandingPages: [],
      daily: [],
    }),
  };
}

function createWorkingDeps(): BuildInsightsReportDeps {
  return {
    now: () => new Date("2026-04-15T12:00:00.000Z"),
    ...createMockSearchClients(),
    ...createMockEdgeAndSeo(),
    analytics: createMockAnalytics(),
  };
}

describe("toolkit insights report", () => {
  test("resolves domains, URLs, sc-domain, and package aliases", () => {
    expect(resolveInsightsTarget("sjer-red")).toEqual({
      input: "sjer-red",
      host: "sjer.red",
      apexZone: "sjer.red",
      originUrl: "https://sjer.red/",
    });
    expect(resolveInsightsTarget("https://docs.ts-mc.net/guides/")).toEqual({
      input: "https://docs.ts-mc.net/guides/",
      host: "docs.ts-mc.net",
      apexZone: "ts-mc.net",
      originUrl: "https://docs.ts-mc.net/",
    });
  });

  test("joins all 5 sources, identifies striking-distance queries, 0-sitemap notices, and AI bot 5xx rates", async () => {
    const report = await buildInsightsReport(
      { site: "sjer.red", days: 28 },
      createWorkingDeps(),
    );

    expect(report.gsc.status).toBe("ok");
    if (report.gsc.status === "ok") {
      expect(
        report.gsc.data.strikingDistanceQueries.map((q) => q.query),
      ).toEqual(["cdk8s homelab"]);
      expect(report.gsc.data.sitemapNotice).toContain("0 sitemaps");
    }
    expect(report.bing.status).toBe("ok");
    if (report.bing.status === "ok") {
      expect(report.bing.data.sitemapNotice).toContain("0 sitemaps");
    }
    expect(report.edge.status).toBe("ok");
    if (report.edge.status === "ok") {
      expect(report.edge.data.aiSearchRequests).toBe(100);
      expect(report.edge.data.bots[0]?.errors5xx).toBe(10);
    }
    expect(report.analytics.status).toBe("ok");
    if (report.analytics.status === "ok") {
      expect(report.analytics.data.aiReferrals?.pageviews).toBe(75);
    }

    const md = formatInsightsReportMarkdown(report);
    expect(md).toContain("# Web Insights Report: sjer.red");
    expect(md).toContain("Striking-Distance Queries");
    expect(md).toContain("OAI-SearchBot");
    expect(md).toContain("ChatGPT");
    expect(report.highlights.some((h) => h.includes("AI Funnel:"))).toBe(true);
    expect(report.highlights.some((h) => h.includes("OAI-SearchBot"))).toBe(
      true,
    );
  });

  test("degrades gracefully when individual upstream sources fail or are missing", async () => {
    const deps = createWorkingDeps();
    const report = await buildInsightsReport(
      { site: "docs.ts-mc.net", days: 14, skipSeo: true },
      {
        ...deps,
        gsc: {
          listSites: async () => {
            throw new Error("GSC 503 outage");
          },
          querySearchAnalytics: async () => ({ rows: [] }),
          listSitemaps: async () => [],
        },
        bing: {
          getUserSites: async () => [
            { url: "https://sjer.red/", isVerified: true },
          ],
          getRankAndTrafficStats: async () => [],
          getCrawlStats: async () => [],
          getCrawlIssues: async () => [],
          getFeeds: async () => [],
        },
        analytics: undefined,
        analyticsUnavailableReason: "Off tailnet",
      },
    );

    expect(report.gsc.status).toBe("unavailable");
    expect(report.bing.status).toBe("unavailable");
    expect(report.analytics.status).toBe("unavailable");
    expect(report.seo.status).toBe("skipped");
    expect(report.edge.status).toBe("ok");
  });

  test("prints help without invoking any source and outputs JSON when requested", async () => {
    const out = captureLogs();
    await dispatchInsightsSubcommand("--help", []);
    expect(out[0]).toContain("toolkit insights - Unified cross-source");

    await dispatchInsightsSubcommand(
      "report",
      ["sjer.red", "--days", "7", "--skip-seo", "--json"],
      createWorkingDeps(),
    );
    const parsed: unknown = JSON.parse(out[1] ?? "{}");
    expect(parsed).toMatchObject({
      days: 7,
      target: { host: "sjer.red" },
      seo: { status: "skipped" },
    });
  });
});
