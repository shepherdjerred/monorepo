import { describe, expect, test } from "vitest";
import type { AnalyticsFacet } from "@shepherdjerred/ops-model/facets.ts";
import { AnalyticsClient } from "./analytics.ts";
import { UpstreamError } from "./http.ts";
import { fakeFetch, sequence } from "./test-support/fake-fetch.ts";

const SAMPLE_FACET: AnalyticsFacet = {
  totalPageviews24h: 570,
  totalDau24h: 130,
  totalWau7d: 490,
  totalExceptions24h: 2,
  sites: [
    {
      siteKey: "sjer-red",
      host: "sjer.red",
      pageviews24h: 450,
      dau24h: 110,
      wau7d: 400,
      dailySeries7d: [60, 62, 65, 64, 68, 61, 70],
      p75LcpMs: 920,
      p75InpMs: 42,
      exceptions24h: 1,
      rageclicks24h: 0,
    },
    {
      siteKey: "scout-prod",
      host: "scout-for-lol.com",
      pageviews24h: 120,
      dau24h: 20,
      wau7d: 90,
      dailySeries7d: [10, 12, 15, 18, 20, 22, 23],
      p75LcpMs: 1450,
      p75InpMs: null,
      exceptions24h: 1,
      rageclicks24h: 2,
    },
  ],
  topPages: [{ host: "sjer.red", path: "/", pageviews24h: 210 }],
  topReferrers: [{ referrer: "github.com", pageviews24h: 44 }],
  funnels: [
    {
      id: "scout",
      name: "Scout Onboarding & Delivery",
      steps: [
        { label: "Guild Installed", count24h: 4, count7d: 18 },
        { label: "First Subscription", count24h: 3, count7d: 12 },
      ],
    },
  ],
};

describe("AnalyticsClient", () => {
  test("fetches opsFacet over tRPC without credentials and validates schema", async () => {
    const { fetch, requests } = sequence({
      result: { data: SAMPLE_FACET },
    });
    const client = new AnalyticsClient({
      baseUrl: "http://analytics.analytics.svc.cluster.local:7460/",
      fetch,
    });

    const facet = await client.opsFacet({
      siteKeys: ["sjer-red", "scout-prod"],
    });

    expect(facet).toEqual(SAMPLE_FACET);
    expect(requests).toHaveLength(1);
    const requestUrl = new URL(requests[0]?.url ?? "");
    expect(requestUrl.origin).toBe(
      "http://analytics.analytics.svc.cluster.local:7460",
    );
    expect(requestUrl.pathname).toBe("/trpc/opsFacet");
    expect(requests[0]?.headers.get("authorization")).toBeNull();
    const parsedInput: unknown = JSON.parse(
      requestUrl.searchParams.get("input") ?? "{}",
    );
    expect(parsedInput).toEqual({ siteKeys: ["sjer-red", "scout-prod"] });
  });

  test("supports calling opsFacet without input", async () => {
    const { fetch, requests } = sequence({
      result: { data: SAMPLE_FACET },
    });
    const client = new AnalyticsClient({
      baseUrl: "http://analytics.analytics.svc.cluster.local:7460",
      fetch,
    });

    await expect(client.opsFacet()).resolves.toEqual(SAMPLE_FACET);
    expect(requests).toHaveLength(1);
  });

  test("rejects malformed opsFacet responses with UpstreamError", async () => {
    const { fetch } = sequence({
      result: { data: { totalPageviews24h: "not-a-number" } },
    });
    const client = new AnalyticsClient({
      baseUrl: "http://analytics.analytics.svc.cluster.local:7460",
      fetch,
    });

    const caught = await client.opsFacet().catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(UpstreamError);
    if (caught instanceof UpstreamError) {
      expect(caught.message).toContain(
        "analytics: response did not match opsFacet schema",
      );
    }
  });

  test("surfaces non-2xx responses as body-free UpstreamError", async () => {
    const { fetch } = fakeFetch(() =>
      Response.json({ error: "sensitive-stack-trace" }, { status: 503 }),
    );
    const client = new AnalyticsClient({
      baseUrl: "http://analytics.analytics.svc.cluster.local:7460",
      fetch,
    });

    const caught = await client.opsFacet().catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(UpstreamError);
    if (caught instanceof UpstreamError) {
      expect(caught.message).toContain("analytics: HTTP 503");
      expect(caught.message).not.toContain("sensitive-stack-trace");
    }
  });

  test("rejects baseUrl with credentials, query string, or bare ?/# delimiters", () => {
    expect(
      () =>
        new AnalyticsClient({
          baseUrl: "http://user:pass@analytics.internal:7460",
        }),
    ).toThrow(/HTTP\(S\) base URL/u);
    expect(
      () =>
        new AnalyticsClient({
          baseUrl: "http://analytics.internal:7460?foo=bar",
        }),
    ).toThrow(/HTTP\(S\) base URL/u);
    expect(
      () =>
        new AnalyticsClient({
          baseUrl: "http://analytics.internal:7460?",
        }),
    ).toThrow(/HTTP\(S\) base URL/u);
    expect(
      () =>
        new AnalyticsClient({
          baseUrl: "http://analytics.internal:7460#",
        }),
    ).toThrow(/HTTP\(S\) base URL/u);
  });
});
