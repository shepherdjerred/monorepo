import { describe, expect, test } from "vitest";
import { auditSite } from "#lib/seo/audit.ts";
import { makeUrlMockFetch as makeMockFetch } from "@shepherdjerred/ops-clients/test-support/web-insights.ts";

const VALID_PAGE_HTML = (canonical: string, ogImage: string) => `<!doctype html>
<html>
<head>
  <title>Jerred Shepherd — Software Engineer</title>
  <meta name="description" content="Personal website and technical notes on homelab and distributed systems." />
  <link rel="canonical" href="${canonical}" />
  <meta property="og:title" content="Jerred Shepherd" />
  <meta property="og:description" content="Personal site" />
  <meta property="og:image" content="${ogImage}" />
  <script type="application/ld+json">{"@context":"https://schema.org","@type":"WebSite","name":"Jerred Shepherd","url":"https://sjer.red/"}</script>
</head>
<body>Hello</body>
</html>`;

describe("SEO & sitemap auditor", () => {
  test("discovers recursive sitemapindex, deduplicates og:image HEAD checks, and passes clean site", async () => {
    const ogHeadCalls: string[] = [];
    const fetchImpl = makeMockFetch(async (url, init) => {
      if (url === "https://sjer.red/robots.txt") {
        return new Response(
          "User-agent: *\nAllow: /\nSitemap: https://sjer.red/sitemap-index.xml\n",
          { status: 200 },
        );
      }
      if (url === "https://sjer.red/sitemap-index.xml") {
        return new Response(
          `<sitemapindex><sitemap><loc>https://sjer.red/sitemap-0.xml</loc></sitemap></sitemapindex>`,
          { status: 200 },
        );
      }
      if (url === "https://sjer.red/sitemap-0.xml") {
        return new Response(
          `<urlset>
            <url><loc>https://sjer.red/</loc></url>
            <url><loc>https://sjer.red/about/</loc></url>
          </urlset>`,
          { status: 200 },
        );
      }
      if (url === "https://sjer.red/og/default.png") {
        ogHeadCalls.push(`${init?.method ?? "GET"} ${url}`);
        return new Response(null, { status: 200 });
      }
      if (url === "https://sjer.red/") {
        return new Response(
          VALID_PAGE_HTML(
            "https://sjer.red/",
            "https://sjer.red/og/default.png",
          ),
          { status: 200 },
        );
      }
      if (url === "https://sjer.red/about/") {
        return new Response(
          VALID_PAGE_HTML(
            "https://sjer.red/about/",
            "https://sjer.red/og/default.png",
          ),
          { status: 200 },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const result = await auditSite({
      targetUrl: "https://sjer.red/",
      fetchImpl,
    });

    expect(result.robots.found).toBe(true);
    expect(result.robots.blocksAll).toBe(false);
    expect(result.sitemapsChecked).toEqual([
      "https://sjer.red/sitemap-index.xml",
      "https://sjer.red/sitemap-0.xml",
    ]);
    expect(result.urlsDiscovered).toBe(2);
    expect(result.urlsAudited).toBe(2);
    expect(result.ogImagesChecked).toBe(1);
    expect(result.ogImagesBroken).toBe(0);
    expect(ogHeadCalls).toEqual(["HEAD https://sjer.red/og/default.png"]);
    expect(result.summary).toEqual({ errors: 0, warnings: 0 });
  });

  test("flags robots Disallow: /, noindex, invalid JSON-LD, missing title, redirect chain, and broken og:image", async () => {
    const fetchImpl = makeMockFetch(async (url, init) => {
      if (url === "https://broken.example/robots.txt") {
        return new Response("User-agent: *\nDisallow: /\n", { status: 200 });
      }
      if (url === "https://broken.example/") {
        return new Response(null, {
          status: 301,
          headers: { location: "https://broken.example/home" },
        });
      }
      if (url === "https://broken.example/home") {
        return new Response(
          `<html><head>
            <meta name="robots" content="noindex, follow" />
            <link rel="canonical" href="not a valid url" />
            <meta property="og:image" content="https://broken.example/missing.png" />
            <script type="application/ld+json">{bad json</script>
          </head></html>`,
          {
            status: 200,
            headers: { "x-robots-tag": "noindex" },
          },
        );
      }
      if (url === "https://broken.example/missing.png") {
        return init?.method === "HEAD"
          ? new Response(null, { status: 405 })
          : new Response("gone", { status: 404 });
      }
      return new Response("Not Found", { status: 404 });
    });

    const result = await auditSite({
      targetUrl: "https://broken.example/",
      fetchImpl,
    });

    expect(result.robots.blocksAll).toBe(true);
    expect(result.siteIssues.map((i) => i.code)).toContain(
      "robots-disallow-all",
    );
    const pageCodes = result.pages[0]?.issues.map((i) => i.code) ?? [];
    expect(pageCodes).toContain("redirect-chain");
    expect(pageCodes).toContain("header-noindex");
    expect(pageCodes).toContain("meta-noindex");
    expect(pageCodes).toContain("missing-title");
    expect(pageCodes).toContain("invalid-canonical");
    expect(pageCodes).toContain("invalid-json-ld");
    expect(pageCodes).toContain("broken-og-image");
    expect(result.ogImagesBroken).toBe(1);
    expect(result.summary.errors).toBeGreaterThanOrEqual(7);
  });

  test("rewrites production sitemap URLs to local preview loopback origin without false canonical warnings", async () => {
    const requestedUrls: string[] = [];
    const fetchImpl = makeMockFetch(async (url) => {
      requestedUrls.push(url);
      if (url === "http://127.0.0.1:4321/robots.txt") {
        return new Response(
          "User-agent: *\nAllow: /\nSitemap: https://sjer.red/sitemap-index.xml\n",
          { status: 200 },
        );
      }
      if (url === "http://127.0.0.1:4321/sitemap-index.xml") {
        return new Response(
          `<urlset><url><loc>https://sjer.red/posts/hello/</loc></url></urlset>`,
          { status: 200 },
        );
      }
      if (url === "http://127.0.0.1:4321/posts/hello/") {
        return new Response(
          VALID_PAGE_HTML(
            "https://sjer.red/posts/hello/",
            "https://sjer.red/og/hello.png",
          ),
          { status: 200 },
        );
      }
      if (url === "http://127.0.0.1:4321/og/hello.png") {
        return new Response(null, { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    });

    const result = await auditSite({
      targetUrl: "http://127.0.0.1:4321/",
      rewriteSitemapOriginTo: "http://127.0.0.1:4321",
      fetchImpl,
    });

    expect(requestedUrls).not.toContain("https://sjer.red/posts/hello/");
    expect(requestedUrls).toContain("http://127.0.0.1:4321/posts/hello/");
    expect(requestedUrls).toContain("http://127.0.0.1:4321/og/hello.png");
    expect(result.summary).toEqual({ errors: 0, warnings: 0 });
  });
});
