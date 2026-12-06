import { afterEach, describe, expect, test, vi } from "vitest";
import {
  dispatchBingSubcommand,
  handleBingCommand,
} from "#handlers/web-insights/bing.ts";
import { INDEXNOW_ENDPOINT } from "#lib/bing/indexnow.ts";
import { getRequestUrl } from "@shepherdjerred/ops-clients/test-support/web-insights.ts";
import { captureConsoleStreams as captureConsole } from "#test/support/web-insights.ts";

const ORIGINAL_FETCH = globalThis.fetch;
const ORIGINAL_BING_KEY = Bun.env["BING_WEBMASTER_API_KEY"];
const ORIGINAL_INDEXNOW_KEY = Bun.env["INDEXNOW_KEY"];

function installFetch(
  impl: (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => Promise<Response>,
): void {
  globalThis.fetch = Object.assign(impl, {
    preconnect: ORIGINAL_FETCH.preconnect,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  globalThis.fetch = ORIGINAL_FETCH;
  if (ORIGINAL_BING_KEY === undefined) {
    Reflect.deleteProperty(Bun.env, "BING_WEBMASTER_API_KEY");
  } else {
    Bun.env["BING_WEBMASTER_API_KEY"] = ORIGINAL_BING_KEY;
  }
  if (ORIGINAL_INDEXNOW_KEY === undefined) {
    Reflect.deleteProperty(Bun.env, "INDEXNOW_KEY");
  } else {
    Bun.env["INDEXNOW_KEY"] = ORIGINAL_INDEXNOW_KEY;
  }
});

describe("toolkit bing CLI", () => {
  test("prints help and validates args without resolving credentials or fetching", async () => {
    Reflect.deleteProperty(Bun.env, "BING_WEBMASTER_API_KEY");
    Reflect.deleteProperty(Bun.env, "INDEXNOW_KEY");

    let fetchCalls = 0;
    installFetch(async () => {
      fetchCalls += 1;
      return new Response("unexpected", { status: 500 });
    });
    const { out } = captureConsole();

    await dispatchBingSubcommand(undefined, []);
    await dispatchBingSubcommand("--help", []);
    await dispatchBingSubcommand("indexnow", ["--help"]);

    expect(out).toHaveLength(3);
    expect(out[0]).toContain("toolkit bing - Bing Webmaster Tools & IndexNow");

    await expect(dispatchBingSubcommand("queries", [])).rejects.toThrow(
      "--site is required",
    );
    await expect(
      dispatchBingSubcommand("queries", ["--site", "sjer.red", "--limit", "0"]),
    ).rejects.toThrow("Invalid --limit");
    await expect(
      dispatchBingSubcommand("url-info", ["--site", "sjer.red"]),
    ).rejects.toThrow("Exactly one URL is required");
    await expect(
      dispatchBingSubcommand("indexnow", ["--host", "sjer.red"]),
    ).rejects.toThrow("At least one URL or --sitemap <url> is required");
    await expect(dispatchBingSubcommand("bogus", [])).rejects.toThrow(
      "Unknown bing subcommand: bogus",
    );

    expect(fetchCalls).toBe(0);
  });

  test("dispatches all Bing Webmaster read subcommands in Markdown and JSON modes", async () => {
    Bun.env["BING_WEBMASTER_API_KEY"] = "test-bing-cli-key";

    installFetch(async (input) => {
      const parsed = new URL(getRequestUrl(input));
      const method = parsed.pathname.split("/").at(-1) ?? "";
      switch (method) {
        case "GetUserSites":
          return Response.json({
            d: [{ Url: "https://sjer.red/", IsVerified: true }],
          });
        case "GetQueryStats":
          return Response.json({
            d: [
              {
                Query: "astro blog",
                Date: "/Date(1700000000000-0800)/",
                Clicks: 10,
                Impressions: 200,
                AvgClickPosition: 2,
                AvgImpressionPosition: 3.5,
              },
            ],
          });
        case "GetPageStats":
          return Response.json({
            d: [
              {
                Query: "https://sjer.red/blog/",
                Date: "/Date(1700000000000-0800)/",
                Clicks: 8,
                Impressions: 150,
                AvgClickPosition: 1.5,
                AvgImpressionPosition: 2.5,
              },
            ],
          });
        case "GetRankAndTrafficStats":
          return Response.json({
            d: [
              {
                Date: "/Date(1700000000000-0800)/",
                Clicks: 25,
                Impressions: 600,
              },
            ],
          });
        case "GetCrawlStats":
          return Response.json({
            d: [
              {
                Date: "/Date(1700000000000-0800)/",
                CrawledPages: 50,
                CrawlErrors: 0,
                InIndex: 48,
                InLinks: 12,
              },
            ],
          });
        case "GetCrawlIssues":
          return Response.json({
            d: [
              {
                Url: "https://sjer.red/old",
                HttpCode: 404,
                Issues: 1,
                InLinks: 0,
                LastCrawled: "/Date(1700000000000-0800)/",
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
                UrlCount: 30,
                LastCrawled: "/Date(1700000000000-0800)/",
              },
            ],
          });
        case "GetUrlInfo":
          return Response.json({
            d: {
              Url: "https://sjer.red/blog/",
              HttpStatus: 200,
              IsPage: true,
              TotalChildUrlCount: 10,
              AnchorCount: 4,
              DocumentSize: 4096,
              LastCrawledDate: "/Date(1700000000000-0800)/",
            },
          });
        default:
          return new Response("not found", { status: 404 });
      }
    });

    const { out } = captureConsole();

    await dispatchBingSubcommand("sites", []);
    expect(out.at(-1)).toContain("https://sjer.red/");

    await dispatchBingSubcommand("queries", [
      "--site",
      "sjer.red",
      "--limit",
      "1",
    ]);
    expect(out.at(-1)).toContain("astro blog");

    await dispatchBingSubcommand("pages", ["--site", "sjer.red", "--json"]);
    expect(JSON.parse(out.at(-1) ?? "{}")).toMatchObject({
      siteUrl: "https://sjer.red/",
    });

    await dispatchBingSubcommand("traffic", ["--site", "sjer.red"]);
    expect(out.at(-1)).toContain("2023-11-14");

    await dispatchBingSubcommand("crawl", ["--site", "sjer.red"]);
    expect(out.at(-1)).toContain("48");

    await dispatchBingSubcommand("issues", ["--site", "sjer.red"]);
    expect(out.at(-1)).toContain("https://sjer.red/old");

    await dispatchBingSubcommand("sitemaps", ["--site", "sjer.red"]);
    expect(out.at(-1)).toContain("sitemap-index.xml");

    await dispatchBingSubcommand("url-info", [
      "--site",
      "sjer.red",
      "https://sjer.red/blog/",
      "--json",
    ]);
    expect(JSON.parse(out.at(-1) ?? "{}")).toMatchObject({
      httpStatus: 200,
      isPage: true,
    });
  });
});

describe("toolkit bing CLI indexnow and error handling", () => {
  test("dispatches indexnow with explicit --key (without INDEXNOW_KEY env) and with --sitemap", async () => {
    Reflect.deleteProperty(Bun.env, "INDEXNOW_KEY");
    const explicitKey = "1234".repeat(8);
    let submittedPayload: unknown;

    installFetch(async (input, init) => {
      const url = getRequestUrl(input);
      if (url === "https://sjer.red/sitemap.xml") {
        return new Response(
          `<urlset><url><loc>https://sjer.red/from-sitemap</loc></url></urlset>`,
          { status: 200 },
        );
      }
      if (url === `https://sjer.red/${explicitKey}.txt`) {
        return new Response(explicitKey, { status: 200 });
      }
      if (url === INDEXNOW_ENDPOINT) {
        submittedPayload =
          typeof init?.body === "string" ? JSON.parse(init.body) : null;
        return new Response("", { status: 200 });
      }
      return new Response("not found", { status: 404 });
    });

    const { out } = captureConsole();

    await dispatchBingSubcommand("indexnow", [
      "--host",
      "sjer.red",
      "--key",
      explicitKey,
      "--sitemap",
      "https://sjer.red/sitemap.xml",
      "https://sjer.red/extra",
      "--json",
    ]);

    expect(JSON.parse(out.at(-1) ?? "{}")).toMatchObject({
      status: "ok",
      submittedCount: 2,
      keyVerified: true,
    });
    expect(submittedPayload).toEqual({
      host: "sjer.red",
      key: explicitKey,
      keyLocation: `https://sjer.red/${explicitKey}.txt`,
      urlList: ["https://sjer.red/extra", "https://sjer.red/from-sitemap"],
    });
  });

  test("handleBingCommand exits 1 and never leaks BING_WEBMASTER_API_KEY", async () => {
    const secretKey = "bing_".concat("dummy_key_000");
    Bun.env["BING_WEBMASTER_API_KEY"] = secretKey;

    installFetch(async (input) => {
      return new Response(`Rejected ${getRequestUrl(input)} ${secretKey}`, {
        status: 401,
      });
    });

    const { err } = captureConsole();
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("EXIT_CALLED");
    });

    await expect(handleBingCommand("sites", [])).rejects.toThrow("EXIT_CALLED");
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(err.join("\n")).toContain("HTTP 401");
    expect(err.join("\n")).toContain("apikey=REDACTED");
    expect(err.join("\n")).not.toContain(secretKey);
  });
});
