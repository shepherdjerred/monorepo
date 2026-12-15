import { describe, expect, test } from "vitest";
import { ServiceIndex } from "@shepherdjerred/ops-model/catalog.ts";
import type { AnalyticsFacet } from "@shepherdjerred/ops-model/facets.ts";
import { register } from "#observability/metrics.ts";
import { collectProductAnalytics } from "./analytics-source.ts";

const SAMPLE_FACET: AnalyticsFacet = {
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

    expect(result.facets?.analytics).toEqual(SAMPLE_FACET);
    expect(result.metrics[0]?.value).toBe(320);
    expect(
      result.signals.find((signal) => signal.id === "analytics:site:sjer-red")
        ?.links,
    ).toEqual([
      {
        kind: "analytics",
        label: "Web analytics",
        url: "https://analytics.tailnet-1a49.ts.net/dashboards/website-metrics?siteKey=sjer-red",
      },
    ]);

    const text = await register.metrics();
    expect(text).toContain(
      'analytics_site_pageviews_24h{site="sjer-red",host="sjer.red",component="temporal-worker"} 320',
    );
    expect(text).toContain(
      'analytics_site_dau_24h{site="sjer-red",host="sjer.red",component="temporal-worker"} 88',
    );
    expect(text).toContain(
      'analytics_site_lcp_p75_ms{site="sjer-red",host="sjer.red",component="temporal-worker"} 1120',
    );
  });

  test("throws when ANALYTICS_URL is unset", async () => {
    await expect(collectProductAnalytics({}, context)).rejects.toThrow(
      /ANALYTICS_URL is required/u,
    );
  });
});
