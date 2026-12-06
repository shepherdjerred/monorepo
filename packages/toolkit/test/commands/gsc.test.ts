import { afterEach, describe, expect, test, vi } from "vitest";
import {
  dispatchGscSubcommand,
  handleGscCommand,
} from "#handlers/web-insights/gsc.ts";
import {
  generateEphemeralRsaKeyPair,
  getRequestUrl,
  gscInspectAndSitemapResponse,
} from "@shepherdjerred/ops-clients/test-support/web-insights.ts";
import { captureConsoleStreams as captureConsole } from "#test/support/web-insights.ts";

const ORIGINAL_FETCH = globalThis.fetch;
const ORIGINAL_GSC_JSON = Bun.env["GSC_SERVICE_ACCOUNT_JSON"];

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

async function generateEphemeralServiceAccountJson(): Promise<string> {
  const { privateKeyPem } = await generateEphemeralRsaKeyPair();
  return JSON.stringify({
    client_email: "gsc-test@example.iam.gserviceaccount.com",
    private_key: privateKeyPem,
    token_uri: "https://oauth2.example.test/token",
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  globalThis.fetch = ORIGINAL_FETCH;
  if (ORIGINAL_GSC_JSON === undefined) {
    Reflect.deleteProperty(Bun.env, "GSC_SERVICE_ACCOUNT_JSON");
  } else {
    Bun.env["GSC_SERVICE_ACCOUNT_JSON"] = ORIGINAL_GSC_JSON;
  }
});

describe("toolkit gsc CLI", () => {
  test("prints help and rejects invalid args without resolving credentials or fetching", async () => {
    Reflect.deleteProperty(Bun.env, "GSC_SERVICE_ACCOUNT_JSON");
    let fetchCalls = 0;
    installFetch(async () => {
      fetchCalls += 1;
      return new Response("unexpected", { status: 500 });
    });
    const { out } = captureConsole();

    await dispatchGscSubcommand(undefined, []);
    await dispatchGscSubcommand("--help", []);
    await dispatchGscSubcommand("query", ["--help"]);

    expect(out).toHaveLength(3);
    expect(out[0]).toContain("toolkit gsc - Google Search Console");

    await expect(dispatchGscSubcommand("query", [])).rejects.toThrow(
      "--site is required",
    );
    await expect(
      dispatchGscSubcommand("query", ["--site", "sjer.red", "--since", "99d"]),
    ).rejects.toThrow('Invalid --since value "99d"');
    await expect(
      dispatchGscSubcommand("query", [
        "--site",
        "sjer.red",
        "--filter",
        "badfilter",
      ]),
    ).rejects.toThrow("Invalid filter expression");
    await expect(
      dispatchGscSubcommand("query", ["--site", "sjer.red", "--limit", "0"]),
    ).rejects.toThrow("Invalid --limit");
    await expect(
      dispatchGscSubcommand("inspect", ["--site", "sjer.red", "not-a-url"]),
    ).rejects.toThrow("Invalid URL to inspect");
    await expect(dispatchGscSubcommand("bogus", [])).rejects.toThrow(
      "Unknown gsc subcommand: bogus",
    );

    expect(fetchCalls).toBe(0);
  });

  test("dispatches sites, query, inspect, and sitemaps in Markdown and JSON modes", async () => {
    Bun.env["GSC_SERVICE_ACCOUNT_JSON"] =
      await generateEphemeralServiceAccountJson();

    const queryBodies: unknown[] = [];

    installFetch(async (input, init) => {
      const url = getRequestUrl(input);
      if (url === "https://oauth2.example.test/token") {
        return Response.json({
          access_token: "ya29.ephemeral-test-token",
          expires_in: 3600,
          token_type: "Bearer",
        });
      }
      if (url.endsWith("/webmasters/v3/sites")) {
        return Response.json({
          siteEntry: [
            { siteUrl: "sc-domain:sjer.red", permissionLevel: "siteOwner" },
          ],
        });
      }
      if (url.includes("/searchAnalytics/query")) {
        queryBodies.push(
          typeof init?.body === "string" ? JSON.parse(init.body) : null,
        );
        return Response.json({
          rows: [
            {
              keys: ["homelab", "https://sjer.red/"],
              clicks: 15,
              impressions: 300,
              ctr: 0.05,
              position: 4.2,
            },
          ],
        });
      }
      const shared = gscInspectAndSitemapResponse(url, "10", "10");
      return shared ?? new Response("not found", { status: 404 });
    });

    const { out } = captureConsole();

    await dispatchGscSubcommand("sites", []);
    expect(out.at(-1)).toContain("sc-domain:sjer.red");

    await dispatchGscSubcommand("sites", ["--json"]);
    expect(JSON.parse(out.at(-1) ?? "[]")).toHaveLength(1);

    await dispatchGscSubcommand("query", [
      "--site",
      "sjer.red",
      "--start",
      "2026-03-01",
      "--end",
      "2026-03-28",
      "--dimensions",
      "query,page",
      "--filter",
      "query~homelab",
      "--filter",
      "country!=usa",
      "--type",
      "web",
      "--state",
      "final",
      "--limit",
      "10",
    ]);
    expect(out.at(-1)).toContain("## GSC Search Analytics: sc-domain:sjer.red");
    expect(out.at(-1)).toContain("5.00%");
    expect(queryBodies[0]).toMatchObject({
      startDate: "2026-03-01",
      endDate: "2026-03-28",
      dimensions: ["query", "page"],
      rowLimit: 10,
    });

    await dispatchGscSubcommand("inspect", [
      "--site",
      "sjer.red",
      "https://sjer.red/",
      "--lang",
      "en-US",
      "--json",
    ]);
    expect(JSON.parse(out.at(-1) ?? "{}")).toMatchObject({
      siteUrl: "sc-domain:sjer.red",
      url: "https://sjer.red/",
    });

    await dispatchGscSubcommand("sitemaps", ["--site", "sjer.red"]);
    expect(out.at(-1)).toContain("https://sjer.red/sitemap-index.xml");

    await dispatchGscSubcommand("sitemaps", [
      "--site",
      "sjer.red",
      "https://sjer.red/sitemap-index.xml",
      "--json",
    ]);
    expect(JSON.parse(out.at(-1) ?? "{}")).toMatchObject({
      siteUrl: "sc-domain:sjer.red",
      sitemap: { path: "https://sjer.red/sitemap-index.xml" },
    });
  });

  test("handleGscCommand exits 1 and redacts secrets on error", async () => {
    const secretJson = await generateEphemeralServiceAccountJson();
    Bun.env["GSC_SERVICE_ACCOUNT_JSON"] = secretJson;

    installFetch(
      async () =>
        new Response(`Auth failed with ${secretJson}`, { status: 401 }),
    );
    const { err } = captureConsole();
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("EXIT_CALLED");
    });

    await expect(handleGscCommand("sites", [])).rejects.toThrow("EXIT_CALLED");
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(err.join("\n")).toContain("HTTP 401");
    expect(err.join("\n")).not.toContain("BEGIN PRIVATE KEY");
  });
});
