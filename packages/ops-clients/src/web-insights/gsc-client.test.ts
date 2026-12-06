import { describe, expect, test } from "vitest";
import {
  GscClient,
  parseDimensionFilter,
  resolveDateRange,
  resolveSiteUrl,
} from "./gsc-client.ts";
import type { GscSite } from "./gsc-schemas.ts";
import {
  getRequestUrl,
  gscInspectAndSitemapResponse,
  makeRawMockFetch as makeMockFetch,
} from "@shepherdjerred/ops-clients/test-support/web-insights.ts";

describe("GSC helpers", () => {
  test("resolveSiteUrl matches exact, sc-domain, https, and http variants", () => {
    const sites: GscSite[] = [
      { siteUrl: "sc-domain:sjer.red", permissionLevel: "siteOwner" },
      { siteUrl: "https://docs.sjer.red/", permissionLevel: "siteFullUser" },
      { siteUrl: "http://legacy.sjer.red/", permissionLevel: "siteFullUser" },
    ];

    expect(resolveSiteUrl("sc-domain:sjer.red", sites)).toBe(
      "sc-domain:sjer.red",
    );
    expect(resolveSiteUrl("sjer.red", sites)).toBe("sc-domain:sjer.red");
    expect(resolveSiteUrl("docs.sjer.red", sites)).toBe(
      "https://docs.sjer.red/",
    );
    expect(resolveSiteUrl("https://docs.sjer.red", sites)).toBe(
      "https://docs.sjer.red/",
    );
    expect(resolveSiteUrl("legacy.sjer.red", sites)).toBe(
      "http://legacy.sjer.red/",
    );

    expect(() => resolveSiteUrl("unknown.example", sites)).toThrow(
      "Accessible sites: sc-domain:sjer.red, https://docs.sjer.red/, http://legacy.sjer.red/",
    );
  });

  test("parseDimensionFilter parses all operators and rejects invalid expressions", () => {
    expect(parseDimensionFilter("query~astro")).toEqual({
      dimension: "query",
      operator: "contains",
      expression: "astro",
    });
    expect(parseDimensionFilter("page==/blog/post")).toEqual({
      dimension: "page",
      operator: "equals",
      expression: "/blog/post",
    });
    expect(parseDimensionFilter("country!=usa")).toEqual({
      dimension: "country",
      operator: "notEquals",
      expression: "usa",
    });
    expect(parseDimensionFilter("query!~spam")).toEqual({
      dimension: "query",
      operator: "notContains",
      expression: "spam",
    });
    expect(parseDimensionFilter("query=*^homelab.*")).toEqual({
      dimension: "query",
      operator: "includingRegex",
      expression: "^homelab.*",
    });
    expect(parseDimensionFilter("page!*^/admin")).toEqual({
      dimension: "page",
      operator: "excludingRegex",
      expression: "^/admin",
    });

    expect(() => parseDimensionFilter("invalid~foo")).toThrow(
      'Invalid filter dimension "invalid"',
    );
    expect(() => parseDimensionFilter("queryfoo")).toThrow(
      "Invalid filter expression",
    );
    expect(() => parseDimensionFilter("query~")).toThrow(
      "Filter expression value cannot be empty",
    );
  });

  test("resolveDateRange handles presets, 2-day final lag, state=all, leap years, and validation", () => {
    const now = new Date("2026-04-10T15:00:00.000Z");

    expect(resolveDateRange({ since: "7d", now })).toEqual({
      startDate: "2026-04-02",
      endDate: "2026-04-08",
    });
    expect(resolveDateRange({ since: "7d", state: "all", now })).toEqual({
      startDate: "2026-04-04",
      endDate: "2026-04-10",
    });
    expect(resolveDateRange({ since: "28d", now })).toEqual({
      startDate: "2026-03-12",
      endDate: "2026-04-08",
    });
    expect(resolveDateRange({ since: "90d", now })).toEqual({
      startDate: "2026-01-09",
      endDate: "2026-04-08",
    });
    expect(
      resolveDateRange({
        since: "12m",
        state: "all",
        now: new Date("2024-02-29T00:00:00.000Z"),
      }),
    ).toEqual({
      startDate: "2023-02-28",
      endDate: "2024-02-29",
    });

    expect(
      resolveDateRange({ start: "2026-03-01", end: "2026-03-15", now }),
    ).toEqual({
      startDate: "2026-03-01",
      endDate: "2026-03-15",
    });
    expect(resolveDateRange({ start: "2026-04-01", now })).toEqual({
      startDate: "2026-04-01",
      endDate: "2026-04-08",
    });

    expect(() =>
      resolveDateRange({ since: "7d", start: "2026-04-01", now }),
    ).toThrow("Cannot combine --since");
    expect(() =>
      resolveDateRange({ start: "2026-02-30", end: "2026-03-01", now }),
    ).toThrow("Date does not exist");
    expect(() =>
      resolveDateRange({ start: "2026-04-10", end: "2026-04-01", now }),
    ).toThrow("is after --end");
  });
});

describe("GscClient", () => {
  test("calls sites, searchAnalytics, urlInspection, and sitemaps endpoints with Bearer auth", async () => {
    const calls: {
      readonly method: string;
      readonly url: string;
      readonly auth: string | null;
      readonly body: unknown;
    }[] = [];

    const mockFetch = makeMockFetch(async (input, init) => {
      const url = getRequestUrl(input);
      const headers = new Headers(init?.headers);
      const body: unknown =
        typeof init?.body === "string" ? JSON.parse(init.body) : null;
      calls.push({
        method: init?.method ?? "GET",
        url,
        auth: headers.get("Authorization"),
        body,
      });

      if (url.endsWith("/webmasters/v3/sites")) {
        return Response.json({
          siteEntry: [
            { siteUrl: "sc-domain:sjer.red", permissionLevel: "siteOwner" },
          ],
        });
      }
      if (url.includes("/searchAnalytics/query")) {
        return Response.json({
          rows: [
            {
              keys: ["homelab", "https://sjer.red/"],
              clicks: 42,
              impressions: 1000,
              ctr: 0.042,
              position: 3.4,
            },
          ],
          responseAggregationType: "byPage",
        });
      }
      const shared = gscInspectAndSitemapResponse(url, "25", "24");
      return shared ?? new Response("not found", { status: 404 });
    });

    const client = new GscClient({
      accessToken: "test-gsc-token",
      fetchImpl: mockFetch,
    });

    const sites = await client.listSites();
    expect(sites).toEqual([
      { siteUrl: "sc-domain:sjer.red", permissionLevel: "siteOwner" },
    ]);

    const analytics = await client.querySearchAnalytics("sc-domain:sjer.red", {
      startDate: "2026-03-01",
      endDate: "2026-03-28",
      dimensions: ["query", "page"],
      type: "web",
      dataState: "final",
      rowLimit: 25,
      startRow: 0,
      dimensionFilterGroups: [
        {
          groupType: "and",
          filters: [parseDimensionFilter("query~homelab")],
        },
      ],
    });
    expect(analytics.rows).toHaveLength(1);
    expect(calls[1]?.url).toBe(
      "https://searchconsole.googleapis.com/webmasters/v3/sites/sc-domain%3Asjer.red/searchAnalytics/query",
    );
    expect(calls[1]?.body).toEqual({
      startDate: "2026-03-01",
      endDate: "2026-03-28",
      dimensions: ["query", "page"],
      type: "web",
      dataState: "final",
      rowLimit: 25,
      startRow: 0,
      dimensionFilterGroups: [
        {
          groupType: "and",
          filters: [
            {
              dimension: "query",
              operator: "contains",
              expression: "homelab",
            },
          ],
        },
      ],
    });

    const inspection = await client.inspectUrl(
      "sc-domain:sjer.red",
      "https://sjer.red/blog/",
      "en-US",
    );
    expect(inspection.inspectionResult.indexStatusResult?.verdict).toBe("PASS");
    expect(calls[2]?.body).toEqual({
      inspectionUrl: "https://sjer.red/blog/",
      siteUrl: "sc-domain:sjer.red",
      languageCode: "en-US",
    });

    const sitemaps = await client.listSitemaps("sc-domain:sjer.red");
    expect(sitemaps).toHaveLength(1);

    const single = await client.getSitemap(
      "sc-domain:sjer.red",
      "https://sjer.red/sitemap-index.xml",
    );
    expect(single.contents?.[0]?.indexed).toBe("24");

    for (const call of calls) {
      expect(call.auth).toBe("Bearer test-gsc-token");
    }
  });

  test("redacts bearer token from HTTP error responses", async () => {
    const secretToken = "ya29.super-secret-gsc-bearer";
    const mockFetch = makeMockFetch(async () => {
      return new Response(
        `Permission denied for token ${secretToken} (Bearer ${secretToken})`,
        { status: 403 },
      );
    });

    const client = new GscClient({
      accessToken: secretToken,
      fetchImpl: mockFetch,
    });

    let message = "";
    try {
      await client.listSites();
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }

    expect(message).toContain("HTTP 403");
    expect(message).not.toContain(secretToken);
  });
});
