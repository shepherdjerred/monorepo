import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  generateEphemeralRsaKeyPair,
  makeUrlMockFetch,
} from "@shepherdjerred/ops-clients/test-support/web-insights.ts";
import {
  webInsightsAiBotErrorRate24h,
  webInsightsAiBotRequests24h,
  webInsightsBingCrawlErrors,
  webInsightsBingInIndex,
  webInsightsGscClicks7d,
  webInsightsGscImpressions7d,
  webInsightsGscSitemapsSubmitted,
  webInsightsLastRunTimestamp,
  webInsightsPsiScore,
} from "#observability/metrics-web-insights.ts";
import {
  collectAllWebInsights,
  recordWebInsightsMetrics,
} from "./activities.ts";

const FIXED_NOW = new Date("2026-12-06T14:45:00.000Z");

const SINGLE_SITE_TARGETS = {
  gscTargets: [{ site: "sjer.red", propertyUrl: "sc-domain:sjer.red" }],
  bingTargets: [{ site: "sjer.red", siteUrl: "https://sjer.red/" }],
  cloudflareHosts: [{ host: "sjer.red", zone: "sjer.red" }],
  psiTargets: [
    { site: "sjer.red", url: "https://sjer.red/", strategy: "mobile" as const },
  ],
};

async function readGaugeValues(gauge: {
  get: () => Promise<{
    values: readonly {
      labels: Record<string, string | number>;
      value: number;
    }[];
  }>;
}): Promise<
  readonly { labels: Record<string, string | number>; value: number }[]
> {
  const metric = await gauge.get();
  return metric.values;
}

function resetAllWebInsightsGauges(): void {
  webInsightsAiBotRequests24h.reset();
  webInsightsAiBotErrorRate24h.reset();
  webInsightsGscClicks7d.reset();
  webInsightsGscImpressions7d.reset();
  webInsightsGscSitemapsSubmitted.reset();
  webInsightsBingInIndex.reset();
  webInsightsBingCrawlErrors.reset();
  webInsightsPsiScore.reset();
  webInsightsLastRunTimestamp.reset();
}

function createHealthyWebInsightsFetch(): typeof fetch {
  return makeUrlMockFetch(async (url) => {
    if (url === "https://oauth2.test.local/token") {
      return Response.json({
        access_token: "ya29.test-gsc-token",
        expires_in: 3600,
        token_type: "Bearer",
      });
    }
    if (url.includes("/searchAnalytics/query")) {
      return Response.json({
        rows: [
          { clicks: 420, impressions: 12_500, ctr: 0.0336, position: 8.2 },
        ],
      });
    }
    if (url.endsWith("/sitemaps")) {
      return Response.json({
        sitemap: [{ path: "https://sjer.red/sitemap-index.xml" }],
      });
    }
    if (url.includes("ssl.bing.com/webmaster/api.svc/json/GetCrawlStats")) {
      return Response.json({
        d: [
          {
            Date: "2026-12-04",
            CrawledPages: 40,
            CrawlErrors: 5,
            InIndex: 110,
            InLinks: 20,
          },
          {
            Date: "2026-12-05",
            CrawledPages: 45,
            CrawlErrors: 2,
            InIndex: 128,
            InLinks: 22,
          },
        ],
      });
    }
    if (url.includes("/zones?per_page=50")) {
      return Response.json({
        success: true,
        result: [
          {
            id: "zone-sjer-red",
            name: "sjer.red",
            status: "active",
            plan: { name: "Free Website" },
            account: { id: "acct-1" },
          },
        ],
      });
    }
    if (url.endsWith("/graphql")) {
      return Response.json({
        data: {
          viewer: {
            zones: [
              {
                httpRequestsAdaptiveGroups: [
                  {
                    count: 18,
                    dimensions: {
                      userAgent: "OAI-SearchBot/1.0",
                      edgeResponseStatus: 200,
                    },
                    sum: { edgeResponseBytes: 18_000 },
                  },
                  {
                    count: 2,
                    dimensions: {
                      userAgent: "PerplexityBot/1.0",
                      edgeResponseStatus: 502,
                    },
                    sum: { edgeResponseBytes: 1200 },
                  },
                  {
                    count: 50,
                    dimensions: {
                      userAgent: "GPTBot/1.2",
                      edgeResponseStatus: 200,
                    },
                    sum: { edgeResponseBytes: 50_000 },
                  },
                  {
                    count: 100,
                    dimensions: {
                      userAgent: "Googlebot/2.1",
                      edgeResponseStatus: 200,
                    },
                    sum: { edgeResponseBytes: 100_000 },
                  },
                ],
              },
            ],
          },
        },
      });
    }
    if (url.includes("pagespeedonline/v5/runPagespeed")) {
      return Response.json({
        lighthouseResult: {
          requestedUrl: "https://sjer.red/",
          finalUrl: "https://sjer.red/",
          categories: {
            performance: { score: 0.96 },
            accessibility: { score: 0.98 },
            "best-practices": { score: 1 },
            seo: { score: 0.92 },
          },
          audits: {},
        },
      });
    }
    return new Response(`Unexpected URL: ${url}`, { status: 404 });
  });
}

beforeEach(() => {
  resetAllWebInsightsGauges();
});

describe("collectAllWebInsights (happy path)", () => {
  test("collects all 4 sources and updates Prometheus gauges synchronously", async () => {
    const { privateKeyPem } = await generateEphemeralRsaKeyPair();
    const gscKeyJson = JSON.stringify({
      client_email: "gsc-reader@test-proj.iam.gserviceaccount.com",
      private_key: privateKeyPem,
      token_uri: "https://oauth2.test.local/token",
    });

    const report = await collectAllWebInsights({
      ...SINGLE_SITE_TARGETS,
      credentials: {
        gscServiceAccountJson: gscKeyJson,
        bingApiKey: "test-bing-key",
        cloudflareToken: "test-cf-token",
        googleApiKey: "test-psi-key",
      },
      fetchImpl: createHealthyWebInsightsFetch(),
      now: FIXED_NOW,
    });

    expect(report.sources.map((s) => [s.source, s.status])).toEqual([
      ["gsc", "ok"],
      ["bing", "ok"],
      ["cloudflare", "ok"],
      ["psi", "ok"],
    ]);
    expect(report.gsc).toEqual([
      {
        site: "sjer.red",
        clicks7d: 420,
        impressions7d: 12_500,
        sitemapsSubmitted: 1,
      },
    ]);
    expect(report.bing).toEqual([
      { site: "sjer.red", inIndex: 128, crawlErrors: 2 },
    ]);
    expect(report.cloudflare).toEqual([
      {
        host: "sjer.red",
        botCategory: "ai_search",
        requests24h: 20,
        status5xx24h: 2,
        errorRate24h: 0.1,
      },
      {
        host: "sjer.red",
        botCategory: "ai_training",
        requests24h: 50,
        status5xx24h: 0,
        errorRate24h: 0,
      },
      {
        host: "sjer.red",
        botCategory: "search_engine",
        requests24h: 100,
        status5xx24h: 0,
        errorRate24h: 0,
      },
    ]);
    expect(report.psi).toEqual([
      {
        site: "sjer.red",
        url: "https://sjer.red/",
        scores: {
          performance: 96,
          accessibility: 98,
          best_practices: 100,
          seo: 92,
        },
      },
    ]);

    recordWebInsightsMetrics(report);

    expect(await readGaugeValues(webInsightsGscClicks7d)).toEqual([
      { labels: { site: "sjer.red" }, value: 420 },
    ]);
    expect(await readGaugeValues(webInsightsGscImpressions7d)).toEqual([
      { labels: { site: "sjer.red" }, value: 12_500 },
    ]);
    expect(await readGaugeValues(webInsightsGscSitemapsSubmitted)).toEqual([
      { labels: { site: "sjer.red" }, value: 1 },
    ]);
    expect(await readGaugeValues(webInsightsBingInIndex)).toEqual([
      { labels: { site: "sjer.red" }, value: 128 },
    ]);
    expect(await readGaugeValues(webInsightsBingCrawlErrors)).toEqual([
      { labels: { site: "sjer.red" }, value: 2 },
    ]);
    expect(await readGaugeValues(webInsightsAiBotRequests24h)).toEqual([
      { labels: { host: "sjer.red", bot_category: "ai_search" }, value: 20 },
      { labels: { host: "sjer.red", bot_category: "ai_training" }, value: 50 },
      {
        labels: { host: "sjer.red", bot_category: "search_engine" },
        value: 100,
      },
    ]);
    expect(await readGaugeValues(webInsightsAiBotErrorRate24h)).toEqual([
      { labels: { host: "sjer.red", bot_category: "ai_search" }, value: 0.1 },
      { labels: { host: "sjer.red", bot_category: "ai_training" }, value: 0 },
      {
        labels: { host: "sjer.red", bot_category: "search_engine" },
        value: 0,
      },
    ]);
    expect(await readGaugeValues(webInsightsPsiScore)).toEqual([
      { labels: { site: "sjer.red", category: "performance" }, value: 96 },
      { labels: { site: "sjer.red", category: "accessibility" }, value: 98 },
      { labels: { site: "sjer.red", category: "best_practices" }, value: 100 },
      { labels: { site: "sjer.red", category: "seo" }, value: 92 },
    ]);
    const timestamps = await readGaugeValues(webInsightsLastRunTimestamp);
    expect(timestamps).toHaveLength(4);
    for (const entry of timestamps) {
      expect(entry.value).toBe(FIXED_NOW.getTime() / 1000);
    }
  });
});

describe("collectAllWebInsights (skip and error handling)", () => {
  test("skips missing optional credentials without updating last_run_timestamp", async () => {
    const report = await collectAllWebInsights({
      ...SINGLE_SITE_TARGETS,
      credentials: {},
      now: FIXED_NOW,
    });

    expect(report.sources.every((s) => s.status === "skipped")).toBe(true);
    recordWebInsightsMetrics(report);
    expect(await readGaugeValues(webInsightsLastRunTimestamp)).toEqual([]);
  });

  test("redacts secrets on upstream failures and only advances timestamps for succeeding sources", async () => {
    const bingSecret = "test-bing-credential";
    const psiSecret = "test-psi-credential";
    const cfSecret = "test-cf-credential";

    webInsightsLastRunTimestamp.set({ source: "bing" }, 1_700_000_000);

    const fetchImpl = makeUrlMockFetch(async (url) => {
      if (url.includes("ssl.bing.com")) {
        return new Response(`Invalid apikey=${bingSecret}`, { status: 403 });
      }
      if (url.includes("pagespeedonline")) {
        return Response.json(
          { error: { message: `Quota exceeded for key=${psiSecret}` } },
          { status: 429 },
        );
      }
      if (url.includes("/zones?per_page=50")) {
        return new Response(`Auth failed for ${cfSecret}`, { status: 401 });
      }
      return new Response("not found", { status: 404 });
    });

    const report = await collectAllWebInsights({
      ...SINGLE_SITE_TARGETS,
      credentials: {
        bingApiKey: bingSecret,
        googleApiKey: psiSecret,
        cloudflareToken: cfSecret,
      },
      fetchImpl,
      now: FIXED_NOW,
    });

    const serializedErrors = JSON.stringify(report.sources);
    expect(serializedErrors).not.toContain(bingSecret);
    expect(serializedErrors).not.toContain(psiSecret);
    expect(serializedErrors).not.toContain(cfSecret);

    expect(report.sources.map((s) => [s.source, s.status])).toEqual([
      ["gsc", "skipped"],
      ["bing", "failed"],
      ["cloudflare", "failed"],
      ["psi", "failed"],
    ]);

    recordWebInsightsMetrics(report);

    expect(await readGaugeValues(webInsightsLastRunTimestamp)).toEqual([
      { labels: { source: "bing" }, value: 1_700_000_000 },
    ]);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test("prefers CLOUDFLARE_WEB_INSIGHTS_API_TOKEN over CLOUDFLARE_API_TOKEN when reading env", async () => {
    vi.stubEnv("GSC_SERVICE_ACCOUNT_JSON", "");
    vi.stubEnv("BING_WEBMASTER_API_KEY", "");
    vi.stubEnv("GOOGLE_WEB_INSIGHTS_API_KEY", "");
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "legacy-cf-token");
    vi.stubEnv(
      "CLOUDFLARE_WEB_INSIGHTS_API_TOKEN",
      "dedicated-web-insights-token",
    );

    const seenAuth: string[] = [];
    const baseFetch = createHealthyWebInsightsFetch();
    const fetchImpl = makeUrlMockFetch(async (url, init) => {
      const auth = new Headers(init?.headers).get("Authorization");
      if (auth !== null) {
        seenAuth.push(auth);
      }
      return await baseFetch(url, init);
    });

    const report = await collectAllWebInsights({
      ...SINGLE_SITE_TARGETS,
      fetchImpl,
      now: FIXED_NOW,
    });
    expect(report.sources.find((s) => s.source === "cloudflare")?.status).toBe(
      "ok",
    );
    expect(seenAuth.length).toBeGreaterThan(0);
    expect(
      seenAuth.every(
        (header) => header === "Bearer dedicated-web-insights-token",
      ),
    ).toBe(true);
  });
});
