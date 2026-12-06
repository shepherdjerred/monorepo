import { afterEach, describe, expect, test, vi } from "vitest";
import { dispatchAuditCommand } from "#handlers/web-insights/audit.ts";
import { evaluateRobotsAiPolicy } from "#lib/seo/ai-robots.ts";
import { emptyLlmsAudit } from "#lib/seo/llms.ts";
import type { AuditCommandDeps } from "#commands/audit/index.ts";
import { captureLogs } from "#test/support/web-insights.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

function createPassingDeps() {
  let serverBoots = 0;
  let serverStops = 0;
  let builtHealthCalls = 0;
  const lighthousePresets: string[] = [];

  const deps: AuditCommandDeps = {
    ensureDevServerImpl: async () => {
      serverBoots += 1;
      return {
        baseUrl: "http://127.0.0.1:4399",
        port: 4399,
        stop: async () => {
          serverStops += 1;
        },
      };
    },
    auditSiteImpl: async (opts) => ({
      targetUrl: opts.targetUrl,
      robots: {
        found: true,
        status: 200,
        blocksAll: false,
        sitemaps: ["https://glitter-boys.com/sitemap-index.xml"],
        aiPolicy: evaluateRobotsAiPolicy("User-agent: *\nAllow: /\n"),
      },
      llms: emptyLlmsAudit(),
      sitemapsChecked: ["http://127.0.0.1:4399/sitemap-index.xml"],
      urlsDiscovered: 2,
      urlsAudited: 2,
      ogImagesChecked: 1,
      ogImagesBroken: 0,
      jsonLdImagesChecked: 0,
      jsonLdImagesBroken: 0,
      internalLinksChecked: 3,
      internalLinksBroken: 0,
      internalLinkRedirectChains: 0,
      siteIssues: [],
      pages: [
        {
          url: "http://127.0.0.1:4399/",
          status: 200,
          redirectChain: [],
          title: "Glitter Boys",
          description: "Desc",
          canonical: "https://glitter-boys.com/",
          ogTitle: "Glitter Boys",
          ogDescription: "Desc",
          ogImage: "https://glitter-boys.com/og.png",
          jsonLdCount: 0,
          jsonLdTypes: [],
          issues: [],
        },
      ],
      summary: { errors: 0, warnings: 0 },
    }),
    runAxeAuditImpl: async (opts) => ({
      urls: [...opts.urls],
      viewports:
        opts.viewport === "both"
          ? ["desktop", "mobile"]
          : [opts.viewport ?? "desktop"],
      colorSchemes:
        opts.colorScheme === "both"
          ? ["light", "dark"]
          : [opts.colorScheme ?? "light"],
      checksRun: opts.urls.length,
      countsByImpact: { critical: 0, serious: 0, moderate: 0, minor: 0 },
      violations: [],
      chromePath: "/usr/bin/chromium",
    }),
    runLocalLighthouseImpl: async (opts) => {
      lighthousePresets.push(opts.preset ?? "mobile");
      return {
        requestedUrl: opts.url,
        finalUrl: opts.url,
        fetchTime: "2026-04-15T12:00:00Z",
        strategy: opts.preset ?? "mobile",
        scores: {
          performance: 98,
          accessibility: 100,
          "best-practices": 100,
          seo: 100,
        },
        metrics: { fcp: null, lcp: null, tbt: null, cls: null, si: null },
        opportunities: [],
        chromePath: "/usr/bin/chromium",
        htmlOutPath: null,
      };
    },
    runBuiltSiteHealthImpl: async () => {
      builtHealthCalls += 1;
      return {
        applicable: true,
        hostname: "glitter-boys.com",
        distDir: "packages/glitter-boys/dist",
        passed: true,
        errors: [],
      };
    },
  };

  return {
    deps,
    counts: () => ({
      serverBoots,
      serverStops,
      builtHealthCalls,
      lighthousePresets,
    }),
  };
}

describe("toolkit audit single-boot orchestrator", () => {
  test("prints help without booting a server", async () => {
    const out = captureLogs();
    const { deps, counts } = createPassingDeps();
    await dispatchAuditCommand(["--help"], deps);
    expect(out[0]).toContain("toolkit audit - Zero-credential single-boot");
    expect(counts().serverBoots).toBe(0);
  });

  test("boots package server ONCE across SEO, axe, Lighthouse (both presets), and built-site-health", async () => {
    const out = captureLogs();
    const { deps, counts } = createPassingDeps();
    await dispatchAuditCommand(
      [
        "glitter-boys",
        "--preset",
        "both",
        "--min-score",
        "performance=90,accessibility=95,seo=95",
        "--json",
      ],
      deps,
    );

    expect(counts()).toEqual({
      serverBoots: 1,
      serverStops: 1,
      builtHealthCalls: 1,
      lighthousePresets: ["mobile", "desktop"],
    });
    const parsed: unknown = JSON.parse(out[0] ?? "{}");
    expect(parsed).toMatchObject({
      target: "glitter-boys",
      mode: "preview",
      passed: true,
      failures: [],
    });
  });

  test("tears down server cleanly and throws when axe serious violation or min-score fails", async () => {
    captureLogs();
    const { deps, counts } = createPassingDeps();
    const failingDeps: AuditCommandDeps = {
      ...deps,
      runAxeAuditImpl: async (opts) => ({
        urls: [...opts.urls],
        viewports: ["desktop"],
        colorSchemes: ["light"],
        checksRun: 1,
        countsByImpact: { critical: 0, serious: 1, moderate: 0, minor: 0 },
        violations: [
          {
            id: "image-alt",
            impact: "serious",
            description: "Images must have alternate text",
            help: "Add alt",
            helpUrl: "https://example.com/image-alt",
            url: opts.urls[0] ?? "",
            viewport: "desktop",
            colorScheme: "light",
            selectors: ["img.hero"],
            nodeCount: 1,
          },
        ],
        chromePath: "/usr/bin/chromium",
      }),
    };

    await expect(
      dispatchAuditCommand(["glitter-boys", "--skip-lighthouse"], failingDeps),
    ).rejects.toThrow(/axe-core found 1 violation/);
    expect(counts().serverBoots).toBe(1);
    expect(counts().serverStops).toBe(1);
  });

  test("skips server boot and built-site-health when targeting a live URL", async () => {
    const out = captureLogs();
    const { deps, counts } = createPassingDeps();
    await dispatchAuditCommand(["https://sjer.red/"], deps);
    expect(counts().serverBoots).toBe(0);
    expect(counts().builtHealthCalls).toBe(0);
    expect(out[0]).toContain(
      "# Local Site Audit: https://sjer.red/ (live-url) — PASS",
    );
  });
});
