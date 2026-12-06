import { describe, expect, test } from "vitest";
import {
  BingWebmasterClient,
  parseBingDate,
  resolveBingSiteUrl,
  sanitizeBingText,
  type BingSite,
} from "./bing-client.ts";
import {
  getRequestUrl,
  makeRawMockFetch as makeMockFetch,
} from "@shepherdjerred/ops-clients/test-support/web-insights.ts";

describe("Bing helpers", () => {
  test("parseBingDate parses WCF /Date(...)/ timestamps and ISO strings", () => {
    expect(parseBingDate("/Date(1700000000000-0800)/")).toBe("2023-11-14");
    expect(parseBingDate("/Date(1700000000000)/")).toBe("2023-11-14");
    expect(parseBingDate("/Date(1700000000000+0000)/")).toBe("2023-11-14");
    expect(parseBingDate("2026-04-01T10:30:00Z")).toBe("2026-04-01");
    expect(() => parseBingDate("not-a-date")).toThrow(
      "Unrecognized Bing date format",
    );
  });

  test("resolveBingSiteUrl resolves bare host, https, http, and trailing slashes", () => {
    const sites: BingSite[] = [
      { url: "https://sjer.red/", isVerified: true },
      { url: "http://legacy.sjer.red/", isVerified: true },
    ];

    expect(resolveBingSiteUrl("https://sjer.red/", sites)).toBe(
      "https://sjer.red/",
    );
    expect(resolveBingSiteUrl("https://sjer.red", sites)).toBe(
      "https://sjer.red/",
    );
    expect(resolveBingSiteUrl("sjer.red", sites)).toBe("https://sjer.red/");
    expect(resolveBingSiteUrl("legacy.sjer.red", sites)).toBe(
      "http://legacy.sjer.red/",
    );
    expect(() => resolveBingSiteUrl("missing.example", sites)).toThrow(
      "Accessible sites: https://sjer.red/, http://legacy.sjer.red/",
    );
  });

  test("sanitizeBingText redacts apikey query parameter and raw secret", () => {
    const secret = "bing_secret_key+with/chars=123";
    const text = `Failed GET https://ssl.bing.com/webmaster/api.svc/json/GetUserSites?apikey=${encodeURIComponent(secret)}&siteUrl=https%3A%2F%2Fsjer.red%2F raw=${secret}`;
    const sanitized = sanitizeBingText(text, secret);

    expect(sanitized).toContain("apikey=REDACTED");
    expect(sanitized).not.toContain(secret);
    expect(sanitized).not.toContain(encodeURIComponent(secret));
  });
});

describe("BingWebmasterClient", () => {
  test("calls all read endpoints and normalizes Bing WCF dates", async () => {
    const apiKey = "test-bing-".concat("00000000");
    const requestedMethods: string[] = [];

    const mockFetch = makeMockFetch(async (input) => {
      const parsed = new URL(getRequestUrl(input));
      expect(parsed.searchParams.get("apikey")).toBe(apiKey);
      const method = parsed.pathname.split("/").at(-1) ?? "";
      requestedMethods.push(method);

      switch (method) {
        case "GetUserSites":
          return Response.json({
            d: [{ Url: "https://sjer.red/", IsVerified: true }],
          });
        case "GetQueryStats":
          return Response.json({
            d: [
              {
                Query: "homelab k8s",
                Date: "/Date(1700000000000-0800)/",
                Clicks: 12,
                Impressions: 340,
                AvgClickPosition: 2.5,
                AvgImpressionPosition: 4.1,
              },
            ],
          });
        case "GetPageStats":
          return Response.json({
            d: [
              {
                Query: "https://sjer.red/blog/",
                Date: "/Date(1700000000000-0800)/",
                Clicks: 20,
                Impressions: 500,
                AvgClickPosition: 1.8,
                AvgImpressionPosition: 3.2,
              },
            ],
          });
        case "GetRankAndTrafficStats":
          return Response.json({
            d: [
              {
                Date: "/Date(1700000000000-0800)/",
                Clicks: 55,
                Impressions: 1200,
              },
            ],
          });
        case "GetCrawlStats":
          return Response.json({
            d: [
              {
                Date: "/Date(1700000000000-0800)/",
                CrawledPages: 120,
                CrawlErrors: 1,
                InIndex: 98,
                InLinks: 45,
                Code2xx: 119,
                Code4xx: 1,
              },
            ],
          });
        case "GetCrawlIssues":
          return Response.json({
            d: [
              {
                Url: "https://sjer.red/missing",
                HttpCode: 404,
                Issues: 2,
                InLinks: 1,
                LastCrawled: "/Date(1700000000000-0800)/",
                Discovered: "/Date(1700000000000-0800)/",
              },
            ],
          });
        case "GetFeeds":
          return Response.json({
            d: [
              {
                Url: "https://sjer.red/sitemap-index.xml",
                Type: "Sitemap",
                Status: "Success",
                Submitted: "/Date(1700000000000-0800)/",
                LastCrawled: "/Date(1700000000000-0800)/",
                UrlCount: 42,
                FileSize: 4096,
                Compressed: false,
              },
            ],
          });
        case "GetUrlInfo":
          expect(parsed.searchParams.get("url")).toBe("https://sjer.red/blog/");
          return Response.json({
            d: {
              Url: "https://sjer.red/blog/",
              HttpStatus: 200,
              IsPage: true,
              TotalChildUrlCount: 15,
              AnchorCount: 8,
              DiscoveryDate: "/Date(1700000000000-0800)/",
              LastCrawledDate: "/Date(1700000000000-0800)/",
              DocumentSize: 18_432,
            },
          });
        default:
          return new Response("unexpected method", { status: 404 });
      }
    });

    const client = new BingWebmasterClient({ apiKey, fetchImpl: mockFetch });
    const sites = await client.getUserSites();
    expect(sites).toEqual([{ url: "https://sjer.red/", isVerified: true }]);

    const queries = await client.getQueryStats("https://sjer.red/");
    expect(queries[0]).toMatchObject({
      query: "homelab k8s",
      date: "2023-11-14",
      clicks: 12,
    });

    const pages = await client.getPageStats("https://sjer.red/");
    expect(pages[0]).toMatchObject({
      page: "https://sjer.red/blog/",
      date: "2023-11-14",
    });

    const traffic = await client.getRankAndTrafficStats("https://sjer.red/");
    expect(traffic[0]).toEqual({
      date: "2023-11-14",
      clicks: 55,
      impressions: 1200,
    });

    const crawl = await client.getCrawlStats("https://sjer.red/");
    expect(crawl[0]?.crawledPages).toBe(120);

    const issues = await client.getCrawlIssues("https://sjer.red/");
    expect(issues[0]).toMatchObject({
      url: "https://sjer.red/missing",
      httpCode: 404,
      lastCrawled: "2023-11-14",
    });

    const feeds = await client.getFeeds("https://sjer.red/");
    expect(feeds[0]?.urlCount).toBe(42);

    const urlInfo = await client.getUrlInfo(
      "https://sjer.red/",
      "https://sjer.red/blog/",
    );
    expect(urlInfo).toMatchObject({
      url: "https://sjer.red/blog/",
      httpStatus: 200,
      lastCrawledDate: "2023-11-14",
    });

    expect(requestedMethods).toEqual([
      "GetUserSites",
      "GetQueryStats",
      "GetPageStats",
      "GetRankAndTrafficStats",
      "GetCrawlStats",
      "GetCrawlIssues",
      "GetFeeds",
      "GetUrlInfo",
    ]);
  });
});

describe("BingWebmasterClient redaction", () => {
  test("NEVER leaks apikey in HTTP, network, or JSON parse error messages", async () => {
    const secretKey = "bing_super_secret_key_99999";

    const networkErrorClient = new BingWebmasterClient({
      apiKey: secretKey,
      fetchImpl: makeMockFetch(async (input) => {
        throw new Error(`ECONNREFUSED for ${getRequestUrl(input)}`);
      }),
    });

    let networkMsg = "";
    try {
      await networkErrorClient.getUserSites();
    } catch (error) {
      networkMsg = error instanceof Error ? error.message : String(error);
    }
    expect(networkMsg).toContain("apikey=REDACTED");
    expect(networkMsg).not.toContain(secretKey);

    const httpErrorClient = new BingWebmasterClient({
      apiKey: secretKey,
      fetchImpl: makeMockFetch(async (input) => {
        return new Response(
          `InvalidApiKey for ${getRequestUrl(input)} (${secretKey})`,
          { status: 401 },
        );
      }),
    });

    let httpMsg = "";
    try {
      await httpErrorClient.getUserSites();
    } catch (error) {
      httpMsg = error instanceof Error ? error.message : String(error);
    }
    expect(httpMsg).toContain("HTTP 401");
    expect(httpMsg).toContain("apikey=REDACTED");
    expect(httpMsg).not.toContain(secretKey);

    const invalidJsonClient = new BingWebmasterClient({
      apiKey: secretKey,
      fetchImpl: makeMockFetch(async () => new Response("<html>oops</html>")),
    });

    let jsonMsg = "";
    try {
      await invalidJsonClient.getUserSites();
    } catch (error) {
      jsonMsg = error instanceof Error ? error.message : String(error);
    }
    expect(jsonMsg).toContain("apikey=REDACTED");
    expect(jsonMsg).not.toContain(secretKey);
  });
});
