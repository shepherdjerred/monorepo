import { describe, expect, test } from "vitest";
import { auditSite } from "#lib/seo/audit.ts";
import { evaluateRobotsAiPolicy } from "#lib/seo/ai-robots.ts";
import { parseAndValidateJsonLd } from "#lib/seo/jsonld.ts";
import type { SeoIssue } from "#lib/seo/html.ts";
import { makeUrlMockFetch as makeMockFetch } from "@shepherdjerred/ops-clients/test-support/web-insights.ts";

describe("per-bot robots.txt AI policy audit", () => {
  test("distinguishes search engines, AI search/citation bots, and AI training crawlers", () => {
    const robots = [
      "User-agent: *",
      "Allow: /",
      "",
      "User-agent: GPTBot",
      "User-agent: ClaudeBot",
      "User-agent: CCBot",
      "Disallow: /",
      "",
      "User-agent: PerplexityBot",
      "Disallow: /",
    ].join("\n");

    const policy = evaluateRobotsAiPolicy(robots);
    expect(policy.searchBlocked).toEqual([]);
    expect(policy.aiSearchBlocked).toEqual(["PerplexityBot"]);
    expect(policy.aiTrainingBlocked).toEqual(["GPTBot", "ClaudeBot", "CCBot"]);
    const oai = policy.bots.find((b) => b.bot === "OAI-SearchBot");
    expect(oai?.allowed).toBe(true);
    expect(oai?.matchedAgent).toBe("*");
  });

  test("prefers specific user-agent allow over wildcard disallow", () => {
    const robots = [
      "User-agent: *",
      "Disallow: /",
      "",
      "User-agent: Googlebot",
      "Allow: /",
    ].join("\n");
    const policy = evaluateRobotsAiPolicy(robots);
    expect(policy.searchBlocked).toEqual(["Bingbot"]);
    expect(policy.bots.find((b) => b.bot === "Googlebot")?.allowed).toBe(true);
  });
});

describe("JSON-LD structured-data validation", () => {
  test("validates @context, @type/@graph, required fields, and extracts image/logo URLs", () => {
    const html = `
      <script type="application/ld+json">
        {
          "@context": "https://schema.org",
          "@graph": [
            {
              "@type": "WebSite",
              "name": "Example",
              "url": "https://example.com/",
              "publisher": {
                "@type": "Organization",
                "logo": { "@type": "ImageObject", "url": "https://example.com/logo.png" }
              }
            },
            {
              "@type": "Article",
              "headline": "Hello",
              "image": ["https://example.com/hero.png"]
            },
            {
              "@type": "FAQPage"
            },
            {
              "@type": "BreadcrumbList",
              "itemListElement": []
            }
          ]
        }
      </script>
      <script type="application/ld+json">
        { "@type": "SoftwareApplication" }
      </script>
    `;
    const issues: SeoIssue[] = [];
    const parsed = parseAndValidateJsonLd(html, "https://example.com/", issues);

    expect(parsed.count).toBe(2);
    expect(parsed.types).toEqual([
      "WebSite",
      "Article",
      "FAQPage",
      "BreadcrumbList",
      "SoftwareApplication",
    ]);
    expect(parsed.imageUrls).toEqual([
      "https://example.com/logo.png",
      "https://example.com/hero.png",
    ]);

    const codes = issues.map((i) => i.code);
    expect(codes).toContain("json-ld-missing-context");
    expect(codes.filter((c) => c === "json-ld-missing-field").length).toBe(4);
  });
});

describe("enhanced auditSite (llms.txt, AI robots, JSON-LD images, internal links)", () => {
  test("audits /llms.txt with loopback origin rewrite, broken JSON-LD image, and internal link errors/redirects", async () => {
    const requestedUrls: string[] = [];
    const fetchImpl = makeMockFetch(async (url, init) => {
      requestedUrls.push(`${init?.method ?? "GET"} ${url}`);
      if (url === "http://127.0.0.1:4321/robots.txt") {
        return new Response(
          [
            "User-agent: *",
            "Allow: /",
            "User-agent: OAI-SearchBot",
            "Disallow: /",
            "User-agent: GPTBot",
            "Disallow: /",
            "Sitemap: https://sjer.red/sitemap-index.xml",
          ].join("\n"),
          { status: 200 },
        );
      }
      if (url === "http://127.0.0.1:4321/sitemap-index.xml") {
        return new Response(
          `<urlset><url><loc>https://sjer.red/</loc></url></urlset>`,
          { status: 200 },
        );
      }
      if (url === "http://127.0.0.1:4321/llms.txt") {
        return new Response(
          [
            "# Jerred Shepherd",
            "",
            "- [Good](https://sjer.red/good/)",
            "- [Missing](https://sjer.red/missing-doc/)",
          ].join("\n"),
          { status: 200 },
        );
      }
      if (url === "http://127.0.0.1:4321/llms-full.txt") {
        return new Response("# Full docs\nAll content here.\n", {
          status: 200,
        });
      }
      if (url === "http://127.0.0.1:4321/") {
        return new Response(
          `<!doctype html><html><head>
            <title>Jerred Shepherd — Engineering</title>
            <meta name="description" content="Personal site and writing." />
            <link rel="canonical" href="https://sjer.red/" />
            <meta property="og:title" content="Jerred" />
            <meta property="og:description" content="Notes" />
            <meta property="og:image" content="https://sjer.red/og.png" />
            <script type="application/ld+json">
              {
                "@context": "https://schema.org",
                "@type": "WebSite",
                "name": "sjer.red",
                "url": "https://sjer.red/",
                "image": "https://sjer.red/broken-ld.png"
              }
            </script>
          </head><body>
            <a href="/good/">Good</a>
            <a href="/broken-page/">Broken</a>
            <a href="/hop-1/">Redirect Chain</a>
            <a href="https://external.example/ignored">External</a>
          </body></html>`,
          { status: 200 },
        );
      }
      if (
        url === "http://127.0.0.1:4321/og.png" ||
        url === "http://127.0.0.1:4321/good/" ||
        url === "http://127.0.0.1:4321/final/"
      ) {
        return new Response(null, { status: 200 });
      }
      if (url === "http://127.0.0.1:4321/hop-1/") {
        return new Response(null, {
          status: 301,
          headers: { location: "/hop-2/" },
        });
      }
      if (url === "http://127.0.0.1:4321/hop-2/") {
        return new Response(null, {
          status: 302,
          headers: { location: "/final/" },
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    const result = await auditSite({
      targetUrl: "http://127.0.0.1:4321/",
      rewriteSitemapOriginTo: "http://127.0.0.1:4321",
      fetchImpl,
    });

    // Origin rewritten: never hit external sjer.red directly
    expect(requestedUrls.some((req) => req.includes("https://sjer.red"))).toBe(
      false,
    );

    // AI robots policy
    expect(result.robots.aiPolicy.aiSearchBlocked).toEqual(["OAI-SearchBot"]);
    expect(result.robots.aiPolicy.aiTrainingBlocked).toEqual(["GPTBot"]);
    expect(result.siteIssues.map((i) => i.code)).toContain(
      "robots-ai-search-blocked",
    );

    // llms.txt & llms-full.txt
    expect(result.llms.found).toBe(true);
    expect(result.llms.fullFound).toBe(true);
    expect(result.llms.hasHeading).toBe(true);
    expect(result.llms.linksChecked).toBe(2);
    expect(result.llms.linksBroken).toBe(1);
    expect(result.siteIssues.map((i) => i.code)).toContain(
      "llms-txt-broken-link",
    );

    // JSON-LD image check
    expect(result.jsonLdImagesChecked).toBe(1);
    expect(result.jsonLdImagesBroken).toBe(1);

    // Internal links
    expect(result.internalLinksChecked).toBe(3);
    expect(result.internalLinksBroken).toBe(1);
    expect(result.internalLinkRedirectChains).toBe(1);

    const pageCodes = result.pages[0]?.issues.map((i) => i.code) ?? [];
    expect(pageCodes).toContain("json-ld-broken-image");
    expect(pageCodes).toContain("broken-internal-link");
    expect(pageCodes).toContain("internal-link-redirect-chain");
  });
});
