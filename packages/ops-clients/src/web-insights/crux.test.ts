import { describe, expect, test } from "vitest";
import { queryCruxHistory, queryCruxRecord, rateCwvMetric } from "./crux.ts";
import { makeUrlMockFetch as makeMockFetch } from "@shepherdjerred/ops-clients/test-support/web-insights.ts";

describe("CrUX CWV and History API client", () => {
  test("rates CWV metrics against Google thresholds", () => {
    expect(rateCwvMetric("largest_contentful_paint", 2500)).toBe("GOOD");
    expect(rateCwvMetric("largest_contentful_paint", 3200)).toBe(
      "NEEDS_IMPROVEMENT",
    );
    expect(rateCwvMetric("largest_contentful_paint", 4500)).toBe("POOR");

    expect(rateCwvMetric("interaction_to_next_paint", 180)).toBe("GOOD");
    expect(rateCwvMetric("interaction_to_next_paint", 350)).toBe(
      "NEEDS_IMPROVEMENT",
    );
    expect(rateCwvMetric("interaction_to_next_paint", 600)).toBe("POOR");

    expect(rateCwvMetric("cumulative_layout_shift", 0.05)).toBe("GOOD");
    expect(rateCwvMetric("cumulative_layout_shift", 0.2)).toBe(
      "NEEDS_IMPROVEMENT",
    );
    expect(rateCwvMetric("cumulative_layout_shift", 0.3)).toBe("POOR");

    expect(rateCwvMetric("first_contentful_paint", 1800)).toBe("GOOD");
    expect(rateCwvMetric("experimental_time_to_first_byte", 1900)).toBe("POOR");
  });

  test("parses CrUX record including string CLS p75 values", async () => {
    const fetchImpl = makeMockFetch(async () =>
      Response.json({
        record: {
          key: { url: "https://sjer.red/", formFactor: "PHONE" },
          collectionPeriod: {
            firstDate: { year: 2026, month: 11, day: 1 },
            lastDate: { year: 2026, month: 11, day: 28 },
          },
          metrics: {
            largest_contentful_paint: {
              percentiles: { p75: 1900 },
              histogram: [
                { density: 0.85 },
                { density: 0.1 },
                { density: 0.05 },
              ],
            },
            cumulative_layout_shift: {
              percentiles: { p75: "0.04" },
              histogram: [
                { density: 0.94 },
                { density: 0.04 },
                { density: 0.02 },
              ],
            },
          },
        },
      }),
    );

    const res = await queryCruxRecord({
      url: "https://sjer.red/",
      formFactor: "PHONE",
      apiKey: "crux-key",
      fetchImpl,
    });

    expect(res.found).toBe(true);
    if (!res.found) return;
    expect(res.usedOriginFallback).toBe(false);
    expect(res.collectionPeriod).toEqual({
      firstDate: "2026-11-01",
      lastDate: "2026-11-28",
    });
    expect(res.metrics.largest_contentful_paint?.p75).toBe(1900);
    expect(res.metrics.largest_contentful_paint?.rating).toBe("GOOD");
    expect(res.metrics.cumulative_layout_shift?.p75).toBe(0.04);
    expect(res.metrics.cumulative_layout_shift?.rating).toBe("GOOD");
  });

  test("returns structured insufficient_data on 404 and supports fallbackOrigin retry", async () => {
    const payloads: string[] = [];
    const fetchImpl = makeMockFetch(async (_url, init) => {
      const body = typeof init?.body === "string" ? init.body : "";
      payloads.push(body);
      if (body.includes('"url"')) {
        return Response.json(
          { error: { code: 404, message: "chrome ux report data not found" } },
          { status: 404 },
        );
      }
      return Response.json({
        record: {
          key: { origin: "https://sjer.red" },
          metrics: {
            largest_contentful_paint: { percentiles: { p75: 2100 } },
          },
        },
      });
    });

    const noFallback = await queryCruxRecord({
      url: "https://sjer.red/obscure-post/",
      apiKey: "crux-key",
      fetchImpl,
    });
    expect(noFallback.found).toBe(false);
    if (noFallback.found) return;
    expect(noFallback.reason).toBe("insufficient_data");
    expect(noFallback.usedOriginFallback).toBe(false);

    payloads.length = 0;
    const withFallback = await queryCruxRecord({
      url: "https://sjer.red/obscure-post/",
      fallbackOrigin: true,
      apiKey: "crux-key",
      fetchImpl,
    });
    expect(payloads).toHaveLength(2);
    expect(withFallback.found).toBe(true);
    if (!withFallback.found) return;
    expect(withFallback.usedOriginFallback).toBe(true);
    expect(withFallback.targetType).toBe("origin");
    expect(withFallback.resolvedTarget).toBe("https://sjer.red");
  });

  test("computes 4-week delta and min/max for CrUX History API", async () => {
    const fetchImpl = makeMockFetch(async () =>
      Response.json({
        record: {
          key: { origin: "https://sjer.red" },
          collectionPeriods: [
            {
              firstDate: { year: 2026, month: 10, day: 1 },
              lastDate: { year: 2026, month: 10, day: 28 },
            },
            {
              firstDate: { year: 2026, month: 10, day: 8 },
              lastDate: { year: 2026, month: 11, day: 4 },
            },
            {
              firstDate: { year: 2026, month: 10, day: 15 },
              lastDate: { year: 2026, month: 11, day: 11 },
            },
            {
              firstDate: { year: 2026, month: 10, day: 22 },
              lastDate: { year: 2026, month: 11, day: 18 },
            },
            {
              firstDate: { year: 2026, month: 10, day: 29 },
              lastDate: { year: 2026, month: 11, day: 25 },
            },
          ],
          metrics: {
            largest_contentful_paint: {
              percentilesTimeseries: { p75s: [2400, 2300, 2100, 2200, 2000] },
            },
            cumulative_layout_shift: {
              percentilesTimeseries: {
                p75s: ["0.08", "0.09", "0.05", "0.06", "0.04"],
              },
            },
          },
        },
      }),
    );

    const res = await queryCruxHistory({
      origin: "https://sjer.red",
      weeks: 25,
      apiKey: "crux-key",
      fetchImpl,
    });

    expect(res.found).toBe(true);
    if (!res.found) return;
    expect(res.weeks).toBe(5);
    expect(res.metrics.largest_contentful_paint).toMatchObject({
      latest: 2000,
      latestRating: "GOOD",
      fourWeekDelta: -400,
      min: 2000,
      max: 2400,
    });
    expect(res.metrics.cumulative_layout_shift).toMatchObject({
      latest: 0.04,
      latestRating: "GOOD",
      fourWeekDelta: -0.04,
      min: 0.04,
      max: 0.09,
    });
  });

  test("redacts API key when CrUX API returns non-404 error", async () => {
    const secret = "test-crux-".concat("00000000");
    const fetchImpl = makeMockFetch(async (url) =>
      Response.json(
        { error: { message: `Invalid key in ${url}` } },
        { status: 403 },
      ),
    );
    try {
      await queryCruxRecord({
        origin: "https://sjer.red",
        apiKey: secret,
        fetchImpl,
      });
      expect.unreachable("expected error");
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      expect(msg).toContain("HTTP 403");
      expect(msg).not.toContain(secret);
      expect(msg).toContain("[REDACTED]");
    }
  });
});
