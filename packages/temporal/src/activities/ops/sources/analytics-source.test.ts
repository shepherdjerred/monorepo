import { describe, expect, test } from "vitest";
import { ServiceIndex } from "@shepherdjerred/ops-model/catalog.ts";
import type { PostHogFacet } from "@shepherdjerred/ops-model/facets.ts";
import { register } from "#observability/metrics.ts";
import { collectProductAnalytics } from "./analytics-source.ts";

const SAMPLE_FACET: PostHogFacet = {
  totalPageviews24h: 320,
  totalDau24h: 88,
  totalWau7d: 310,
  totalExceptions24h: 1,
  sites: [
    {
      siteKey: "sjer-red",
      host: "sjer.red",
      pageviews24h: 320,
      dau24h: 88,
      wau7d: 310,
      dailySeries7d: [40, 42, 45, 48, 50, 46, 49],
      p75LcpMs: 1120,
      p75InpMs: 36,
      exceptions24h: 1,
      rageclicks24h: 0,
    },
  ],
  topPages: [{ host: "sjer.red", path: "/", pageviews24h: 190 }],
  topReferrers: [{ referrer: "news.ycombinator.com", pageviews24h: 25 }],
  funnels: [
    {
      id: "scout",
      name: "Scout Onboarding & Delivery",
      steps: [{ label: "Guild Installed", count24h: 2, count7d: 9 }],
    },
  ],
};

function hogqlResponse(body: string): Response {
  if (body.includes("pageviews_24h")) {
    return Response.json({
      columns: [
        "site_key",
        "host",
        "day",
        "pageviews",
        "pageviews_24h",
        "dau_24h",
        "wau_7d",
        "exceptions_24h",
        "rageclicks_24h",
      ],
      results: [["sjer-red", "sjer.red", "2026-10-01", 40, 40, 12, 30, 0, 0]],
    });
  }
  if (body.includes("$pathname")) {
    return Response.json({
      columns: ["host", "path", "pageviews"],
      results: [["sjer.red", "/", 25]],
    });
  }
  if (body.includes("$web_vitals")) {
    return Response.json({
      columns: ["host", "lcp_p75", "inp_p75", "samples"],
      results: [["sjer.red", 980, 45, 20]],
    });
  }
  if (body.includes("$referring_domain")) {
    return Response.json({
      columns: ["referring_domain", "count"],
      results: [["github.com", 5]],
    });
  }
  return Response.json({
    columns: ["event", "count_24h", "count_7d"],
    results: [],
  });
}

describe("product analytics collector", () => {
  const context = {
    now: new Date("2026-10-01T12:00:00Z"),
    services: new ServiceIndex(),
  };

  test("uses AnalyticsClient in one cluster call and records gauges when ANALYTICS_URL is set", async () => {
    const requests: string[] = [];
    const result = await collectProductAnalytics(
      {
        analyticsUrl: "http://analytics.analytics.svc.cluster.local:7460",
        posthogApiKey: "unused-when-analytics-url-is-set",
        fetch: (input) => {
          requests.push(String(input));
          return Promise.resolve(
            Response.json({ result: { data: SAMPLE_FACET } }),
          );
        },
      },
      context,
    );

    expect(requests).toHaveLength(1);
    const requestUrl = new URL(requests[0] ?? "");
    expect(requestUrl.origin).toBe(
      "http://analytics.analytics.svc.cluster.local:7460",
    );
    expect(requestUrl.pathname).toBe("/trpc/opsFacet");
    const parsedInput: unknown = JSON.parse(
      requestUrl.searchParams.get("input") ?? "{}",
    );
    expect(parsedInput).toMatchObject({
      siteKeys: expect.arrayContaining(["sjer-red", "scout-prod", "ts-mc"]),
    });

    expect(result.facets?.posthog).toEqual(SAMPLE_FACET);
    expect(result.metrics[0]?.value).toBe(320);
    expect(
      result.signals.find((signal) => signal.id === "posthog:site:sjer-red")
        ?.links,
    ).toEqual([
      {
        kind: "posthog",
        label: "Web analytics",
        url: "https://analytics.tailnet-1a49.ts.net/dashboards/website-metrics?siteKey=sjer-red",
      },
    ]);

    const text = await register.metrics();
    expect(text).toContain(
      'posthog_site_pageviews_24h{site="sjer-red",host="sjer.red",component="temporal-worker"} 320',
    );
    expect(text).toContain(
      'posthog_site_dau_24h{site="sjer-red",host="sjer.red",component="temporal-worker"} 88',
    );
    expect(text).toContain(
      'posthog_site_lcp_p75_ms{site="sjer-red",host="sjer.red",component="temporal-worker"} 1120',
    );
  });

  test("falls back to PostHogClient when ANALYTICS_URL is unset", async () => {
    const requests: string[] = [];
    const result = await collectProductAnalytics(
      {
        posthogApiKey: "phx_fallback_key",
        fetch: (input, init) => {
          requests.push(String(input));
          const body = typeof init?.body === "string" ? init.body : "";
          return Promise.resolve(hogqlResponse(body));
        },
      },
      context,
    );

    expect(requests).toHaveLength(5);
    expect(
      requests.every((url) => url.startsWith("https://us.posthog.com/")),
    ).toBe(true);
    expect(result.facets?.posthog?.totalPageviews24h).toBe(40);
    expect(
      result.signals.find((signal) => signal.id === "posthog:site:sjer-red")
        ?.links,
    ).toEqual([
      {
        kind: "posthog",
        label: "Web analytics",
        url: "https://us.posthog.com/project/549883/web",
      },
    ]);
  });

  test("throws when neither ANALYTICS_URL nor POSTHOG_PERSONAL_API_KEY is set", async () => {
    await expect(collectProductAnalytics({}, context)).rejects.toThrow(
      /ANALYTICS_URL or POSTHOG_PERSONAL_API_KEY/u,
    );
  });
});
