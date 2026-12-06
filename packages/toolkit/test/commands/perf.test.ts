import { afterEach, describe, expect, test, vi } from "vitest";
import { dispatchPerfSubcommand } from "#handlers/web-insights/perf.ts";
import type { LocalLighthouseResult } from "#lib/perf/local-lighthouse.ts";
import type { EnsureDevServerOptions } from "#lib/screenshot/dev-server.ts";
import type { PackageEntry } from "#lib/screenshot/types.ts";
import { makeUrlMockFetch as makeMockFetch } from "@shepherdjerred/ops-clients/test-support/web-insights.ts";
import { captureLogs } from "#test/support/web-insights.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("toolkit perf CLI", () => {
  test("validates --help and bad arguments before resolving credentials", async () => {
    const out = captureLogs();
    const resolveCalls: (readonly string[])[] = [];
    const resolveCredentialsImpl = async (names: readonly string[]) => {
      resolveCalls.push(names);
    };

    await dispatchPerfSubcommand("--help", [], {
      resolveCredentialsImpl,
      env: {},
    });
    await dispatchPerfSubcommand("psi", ["--help"], {
      resolveCredentialsImpl,
      env: {},
    });
    expect(out[0]).toContain("toolkit perf");

    await expect(
      dispatchPerfSubcommand("psi", ["not-a-url"], {
        resolveCredentialsImpl,
        env: {},
      }),
    ).rejects.toThrow(/Invalid URL/);

    await expect(
      dispatchPerfSubcommand(
        "cwv",
        ["https://sjer.red", "--form-factor", "tv"],
        {
          resolveCredentialsImpl,
          env: {},
        },
      ),
    ).rejects.toThrow(/Invalid --form-factor/);

    expect(resolveCalls).toHaveLength(0);
  });

  test("dispatches psi, cwv, and history with lazy GOOGLE_WEB_INSIGHTS_API_KEY resolution", async () => {
    const out = captureLogs();
    const env: Record<string, string | undefined> = {};
    const resolvedSets: (readonly string[])[] = [];

    const resolveCredentialsImpl = async (names: readonly string[]) => {
      resolvedSets.push(names);
      env["GOOGLE_WEB_INSIGHTS_API_KEY"] = "lazy-resolved-key";
    };

    const fetchImpl = makeMockFetch(async (url) => {
      if (url.includes("runPagespeed")) {
        return Response.json({
          lighthouseResult: {
            requestedUrl: "https://sjer.red/",
            finalUrl: "https://sjer.red/",
            categories: { performance: { score: 0.95 }, seo: { score: 1 } },
            audits: {},
          },
        });
      }
      if (url.includes("queryHistoryRecord")) {
        return Response.json({
          record: {
            key: { origin: "https://sjer.red" },
            collectionPeriods: [
              {
                firstDate: { year: 2026, month: 11, day: 1 },
                lastDate: { year: 2026, month: 11, day: 28 },
              },
            ],
            metrics: {
              largest_contentful_paint: {
                percentilesTimeseries: { p75s: [1800] },
              },
            },
          },
        });
      }
      return Response.json({
        record: {
          key: { url: "https://sjer.red/" },
          metrics: {
            largest_contentful_paint: { percentiles: { p75: 1750 } },
          },
        },
      });
    });

    await dispatchPerfSubcommand("psi", ["https://sjer.red/", "--json"], {
      fetchImpl,
      resolveCredentialsImpl,
      env,
    });
    expect(resolvedSets).toEqual([["GOOGLE_WEB_INSIGHTS_API_KEY"]]);
    expect(JSON.parse(out[0] ?? "{}")).toMatchObject({
      scores: { performance: 95, seo: 100 },
    });

    await dispatchPerfSubcommand(
      "cwv",
      ["https://sjer.red/", "--form-factor", "phone", "--json"],
      { fetchImpl, resolveCredentialsImpl, env },
    );
    expect(JSON.parse(out[1] ?? "{}")).toMatchObject({
      found: true,
      formFactor: "PHONE",
    });

    await dispatchPerfSubcommand(
      "history",
      ["https://sjer.red/", "--origin", "--weeks", "12", "--json"],
      { fetchImpl, resolveCredentialsImpl, env },
    );
    expect(JSON.parse(out[2] ?? "{}")).toMatchObject({
      found: true,
      targetType: "origin",
    });
  });

  test("local never resolves credentials, boots package in preview mode, stops server, and enforces --min-score", async () => {
    const out = captureLogs();
    let credentialCalls = 0;
    const startedEntries: PackageEntry[] = [];
    let startedOptions: EnsureDevServerOptions | undefined;
    let stopCalls = 0;

    const fakeReport: LocalLighthouseResult = {
      requestedUrl: "http://127.0.0.1:4321/",
      finalUrl: "http://127.0.0.1:4321/",
      fetchTime: null,
      strategy: "mobile",
      scores: { performance: 82, seo: 96 },
      metrics: { fcp: null, lcp: null, tbt: null, cls: null, si: null },
      opportunities: [],
      chromePath: "/fake/chrome",
      htmlOutPath: null,
    };

    await expect(
      dispatchPerfSubcommand(
        "local",
        ["ts-mc-docs", "--min-score", "performance=90,seo=95", "--json"],
        {
          env: {},
          resolveCredentialsImpl: async () => {
            credentialCalls += 1;
          },
          ensureDevServerImpl: async (entry, options) => {
            startedEntries.push(entry);
            startedOptions = options;
            return {
              baseUrl: "http://127.0.0.1:4321",
              port: 4321,
              stop: async () => {
                stopCalls += 1;
              },
            };
          },
          runLocalLighthouseImpl: async () => fakeReport,
        },
      ),
    ).rejects.toThrow(/performance=82 \(min 90\)/);

    expect(credentialCalls).toBe(0);
    expect(startedEntries[0]?.alias).toBe("ts-mc-docs");
    expect(startedOptions?.mode).toBe("preview");
    expect(stopCalls).toBe(1);
    expect(JSON.parse(out[0] ?? "{}")).toMatchObject({
      scores: { performance: 82, seo: 96 },
      minScoreCheck: {
        passed: false,
        failures: [{ category: "performance", actual: 82, required: 90 }],
      },
    });
  });
});
