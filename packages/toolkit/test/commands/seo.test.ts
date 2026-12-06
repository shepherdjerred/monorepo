import { afterEach, describe, expect, test, vi } from "vitest";
import { dispatchSeoSubcommand } from "#handlers/web-insights/seo.ts";
import type { EnsureDevServerOptions } from "#lib/screenshot/dev-server.ts";
import type { PackageEntry } from "#lib/screenshot/types.ts";
import { makeUrlMockFetch as makeMockFetch } from "@shepherdjerred/ops-clients/test-support/web-insights.ts";
import { captureLogs } from "#test/support/web-insights.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("toolkit seo CLI", () => {
  test("prints help without making network requests", async () => {
    const out = captureLogs();
    let fetchCalls = 0;
    const fetchImpl = makeMockFetch(async () => {
      fetchCalls += 1;
      return new Response("unexpected", { status: 500 });
    });

    await dispatchSeoSubcommand("--help", [], { fetchImpl });
    await dispatchSeoSubcommand("check", ["--help"], { fetchImpl });

    expect(fetchCalls).toBe(0);
    expect(out[0]).toContain("toolkit seo - Zero-credential SEO");
  });

  test("enforces --strict for warnings and exits non-zero on errors", async () => {
    const out = captureLogs();
    const fetchImpl = makeMockFetch(async (url) => {
      if (url.endsWith("/robots.txt")) {
        return new Response("User-agent: *\nAllow: /\n", { status: 200 });
      }
      if (url === "https://warn.example/") {
        return new Response(
          `<html><head>
            <title>Valid Page Title For Warning Check</title>
            <link rel="canonical" href="https://warn.example/" />
          </head></html>`,
          { status: 200 },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    await dispatchSeoSubcommand("check", ["https://warn.example/", "--json"], {
      fetchImpl,
    });
    const parsed: unknown = JSON.parse(out[0] ?? "{}");
    expect(parsed).toMatchObject({
      summary: { errors: 0 },
    });

    await expect(
      dispatchSeoSubcommand("check", ["https://warn.example/", "--strict"], {
        fetchImpl,
      }),
    ).rejects.toThrow(/--strict mode/);
  });

  test("boots workspace package in preview mode by default (dev with --dev) and stops server", async () => {
    const out = captureLogs();
    const startedEntries: PackageEntry[] = [];
    let startedMode: EnsureDevServerOptions["mode"];
    let stopCalls = 0;

    const fetchImpl = makeMockFetch(async (url) => {
      if (url === "http://127.0.0.1:4321/robots.txt") {
        return new Response(
          "User-agent: *\nAllow: /\nSitemap: https://docs.ts-mc.net/sitemap-index.xml\n",
          { status: 200 },
        );
      }
      if (url === "http://127.0.0.1:4321/sitemap-index.xml") {
        return new Response(
          `<urlset><url><loc>https://docs.ts-mc.net/</loc></url></urlset>`,
          { status: 200 },
        );
      }
      if (url === "http://127.0.0.1:4321/") {
        return new Response(
          `<html><head>
            <title>The Storm Minecraft Docs</title>
            <meta name="description" content="Official guide for The Storm Minecraft server." />
            <link rel="canonical" href="https://docs.ts-mc.net/" />
            <meta property="og:title" content="The Storm Docs" />
            <meta property="og:description" content="Official guide" />
            <meta property="og:image" content="https://docs.ts-mc.net/og.png" />
          </head></html>`,
          { status: 200 },
        );
      }
      if (url === "http://127.0.0.1:4321/og.png") {
        return new Response(null, { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    });

    await dispatchSeoSubcommand("check", ["landing-pages", "--dev", "--json"], {
      fetchImpl,
      ensureDevServerImpl: async (entry, options) => {
        startedEntries.push(entry);
        startedMode = options?.mode;
        return {
          baseUrl: "http://127.0.0.1:4321",
          port: 4321,
          stop: async () => {
            stopCalls += 1;
          },
        };
      },
    });

    expect(startedEntries[0]?.alias).toBe("landing-pages");
    expect(startedMode).toBe("dev");
    expect(stopCalls).toBe(1);
    expect(JSON.parse(out[0] ?? "{}")).toMatchObject({
      urlsAudited: 1,
      ogImagesChecked: 1,
      ogImagesBroken: 0,
      summary: { errors: 0, warnings: 0 },
    });
  });
});
