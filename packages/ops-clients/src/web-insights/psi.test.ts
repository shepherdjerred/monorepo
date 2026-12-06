import { describe, expect, test } from "vitest";
import { redactApiKey, runPageSpeedInsights } from "./psi.ts";
import { makeUrlMockFetch as makeMockFetch } from "@shepherdjerred/ops-clients/test-support/web-insights.ts";

describe("PageSpeed Insights client", () => {
  test("parses category scores, lab metrics, CrUX experience, and sorted opportunities", async () => {
    const seenUrls: string[] = [];
    const fetchImpl = makeMockFetch(async (url) => {
      seenUrls.push(url);
      return Response.json({
        id: "https://sjer.red/",
        loadingExperience: {
          id: "https://sjer.red/",
          overall_category: "FAST",
          metrics: {
            LARGEST_CONTENTFUL_PAINT_MS: {
              percentile: 1450,
              category: "FAST",
              distributions: [
                { min: 0, max: 2500, proportion: 0.91 },
                { min: 2500, max: 4000, proportion: 0.06 },
                { min: 4000, proportion: 0.03 },
              ],
            },
          },
        },
        originLoadingExperience: {
          id: "https://sjer.red",
          overall_category: "FAST",
          origin_fallback: true,
          metrics: {},
        },
        lighthouseResult: {
          requestedUrl: "https://sjer.red/",
          finalUrl: "https://sjer.red/",
          fetchTime: "2026-12-05T12:00:00.000Z",
          categories: {
            performance: { score: 0.94 },
            accessibility: { score: 0.98 },
            "best-practices": { score: 1 },
            seo: { score: 0.92 },
          },
          audits: {
            "first-contentful-paint": {
              title: "First Contentful Paint",
              numericValue: 820,
              numericUnit: "millisecond",
              displayValue: "0.8 s",
              score: 0.99,
            },
            "largest-contentful-paint": {
              title: "Largest Contentful Paint",
              numericValue: 1620,
              numericUnit: "millisecond",
              displayValue: "1.6 s",
              score: 0.95,
            },
            "total-blocking-time": {
              title: "Total Blocking Time",
              numericValue: 40,
              numericUnit: "millisecond",
              displayValue: "40 ms",
              score: 1,
            },
            "cumulative-layout-shift": {
              title: "Cumulative Layout Shift",
              numericValue: 0.02,
              numericUnit: "unitless",
              displayValue: "0.02",
              score: 1,
            },
            "speed-index": {
              title: "Speed Index",
              numericValue: 1300,
              numericUnit: "millisecond",
              displayValue: "1.3 s",
              score: 0.98,
            },
            "render-blocking-resources": {
              title: "Eliminate render-blocking resources",
              score: 0.45,
              displayValue: "Potential savings of 420 ms",
              details: {
                type: "opportunity",
                overallSavingsMs: 420,
              },
            },
            "unused-javascript": {
              title: "Reduce unused JavaScript",
              score: 0.6,
              details: {
                type: "opportunity",
                overallSavingsMs: 180,
                overallSavingsBytes: 51_200,
              },
            },
            "meta-description": {
              title: "Document does not have a meta description",
              score: 0,
              scoreDisplayMode: "binary",
            },
            "network-requests": {
              title: "Network Requests",
              score: null,
              scoreDisplayMode: "informative",
            },
          },
        },
      });
    });

    const result = await runPageSpeedInsights("https://sjer.red/", {
      apiKey: "super-secret-psi-key",
      strategy: "desktop",
      categories: ["performance", "seo"],
      fetchImpl,
    });

    const requestUrl = new URL(seenUrls[0] ?? "");
    expect(requestUrl.searchParams.get("url")).toBe("https://sjer.red/");
    expect(requestUrl.searchParams.get("strategy")).toBe("desktop");
    expect(requestUrl.searchParams.get("key")).toBe("super-secret-psi-key");
    expect(requestUrl.searchParams.getAll("category")).toEqual([
      "performance",
      "seo",
    ]);

    expect(result.scores).toEqual({
      performance: 94,
      accessibility: 98,
      "best-practices": 100,
      seo: 92,
    });
    expect(result.metrics.lcp?.numericValue).toBe(1620);
    expect(result.metrics.cls?.displayValue).toBe("0.02");
    expect(result.loadingExperience?.overallCategory).toBe("FAST");
    expect(result.originLoadingExperience?.originFallback).toBe(true);
    expect(result.opportunities.map((o) => o.id)).toEqual([
      "render-blocking-resources",
      "unused-javascript",
      "meta-description",
    ]);
    expect(result.opportunities[0]?.savingsMs).toBe(420);
  });

  test("redacts API key from HTTP and network error messages", async () => {
    const secret = "test-psi-".concat("00000000");
    const failingHttpFetch = makeMockFetch(async (url) => {
      return Response.json(
        { error: { message: `Quota exceeded for ${url}` } },
        { status: 429 },
      );
    });

    await expect(
      runPageSpeedInsights("https://sjer.red/", {
        apiKey: secret,
        fetchImpl: failingHttpFetch,
      }),
    ).rejects.toThrow(/HTTP 429/);

    try {
      await runPageSpeedInsights("https://sjer.red/", {
        apiKey: secret,
        fetchImpl: failingHttpFetch,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      expect(msg).not.toContain(secret);
      expect(msg).toContain("[REDACTED]");
    }

    const failingNetFetch = makeMockFetch(async (url) => {
      throw new Error(`ECONNRESET contacting ${url}`);
    });
    try {
      await runPageSpeedInsights("https://sjer.red/", {
        apiKey: secret,
        fetchImpl: failingNetFetch,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      expect(msg).not.toContain(secret);
      expect(msg).toContain("[REDACTED]");
    }

    expect(
      redactApiKey(`https://example.com?key=${secret}&foo=1`, secret),
    ).toBe("https://example.com?key=[REDACTED]&foo=1");
  });
});
