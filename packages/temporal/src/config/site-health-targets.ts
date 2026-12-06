import {
  SiteHealthTargetSchema,
  type SiteHealthTarget,
} from "#shared/site-health/types.ts";

/**
 * Retired static sites still present in `platform-model.json` during an edge
 * redirect transition; excluded from live site-health probing.
 */
export const SITE_HEALTH_RETIRED_STATIC_SITES: ReadonlySet<string> = new Set([
  "clauderon.com",
]);

const RAW_SITE_HEALTH_TARGETS: readonly SiteHealthTarget[] = [
  // Public static & dynamic sites
  {
    host: "sjer.red",
    visibility: "public",
    expectCsp: true,
    expectRobotsTxt: true,
    sitemapPath: "/sitemap-index.xml",
    expectLlmsTxt: true,
    expectFaviconIco: true,
    expectReal404: true,
    checkWwwRedirect: true,
  },
  {
    host: "wiki.sjer.red",
    visibility: "public",
    expectCsp: true,
    expectRobotsTxt: true,
    sitemapPath: "/sitemap-index.xml",
    expectLlmsTxt: true,
    expectFaviconIco: true,
    expectReal404: true,
    checkWwwRedirect: false,
  },
  {
    host: "scout-for-lol.com",
    visibility: "public",
    expectCsp: true,
    expectRobotsTxt: true,
    sitemapPath: "/sitemap-index.xml",
    expectLlmsTxt: true,
    expectFaviconIco: true,
    expectReal404: true,
    checkWwwRedirect: true,
  },
  {
    host: "docs.ts-mc.net",
    visibility: "public",
    expectCsp: true,
    expectRobotsTxt: true,
    sitemapPath: "/sitemap-index.xml",
    expectLlmsTxt: true,
    expectFaviconIco: true,
    expectReal404: true,
    checkWwwRedirect: false,
  },
  {
    host: "ts-mc.net",
    visibility: "public",
    expectCsp: true,
    expectRobotsTxt: true,
    sitemapPath: "/sitemap.xml",
    expectLlmsTxt: false,
    expectFaviconIco: true,
    expectReal404: true,
    checkWwwRedirect: true,
  },
  {
    host: "stats.ts-mc.net",
    visibility: "public",
    expectCsp: true,
    expectRobotsTxt: true,
    expectLlmsTxt: false,
    expectFaviconIco: true,
    expectReal404: true,
    checkWwwRedirect: false,
  },
  {
    host: "public.ts-mc.net",
    visibility: "public",
    expectCsp: true,
    expectRobotsTxt: true,
    sitemapPath: "/sitemap-index.xml",
    expectLlmsTxt: false,
    expectFaviconIco: true,
    expectReal404: true,
    checkWwwRedirect: false,
  },
  {
    // Alias serving the `landing-pages` bucket at `/the-storm/about/`; its
    // shared robots.txt points to the canonical `public.ts-mc.net` sitemap.
    host: "join.ts-mc.net",
    visibility: "public",
    expectCsp: true,
    expectRobotsTxt: true,
    sitemapPath: "/sitemap-index.xml",
    expectedRobotsSitemapUrl: "https://public.ts-mc.net/sitemap-index.xml",
    expectLlmsTxt: false,
    expectFaviconIco: true,
    expectReal404: true,
    checkWwwRedirect: false,
  },
  {
    host: "glitter-boys.com",
    visibility: "public",
    expectCsp: true,
    expectRobotsTxt: true,
    sitemapPath: "/sitemap-index.xml",
    expectLlmsTxt: false,
    expectFaviconIco: true,
    expectReal404: true,
    checkWwwRedirect: true,
  },
  {
    host: "cook.sjer.red",
    visibility: "public",
    expectCsp: true,
    expectRobotsTxt: true,
    sitemapPath: "/sitemap-index.xml",
    expectLlmsTxt: false,
    expectFaviconIco: true,
    expectReal404: true,
    checkWwwRedirect: false,
  },
  {
    host: "cross-compilers.sjer.red",
    visibility: "public",
    expectCsp: true,
    expectRobotsTxt: true,
    sitemapPath: "/sitemap-index.xml",
    expectLlmsTxt: false,
    expectFaviconIco: true,
    expectReal404: true,
    checkWwwRedirect: false,
  },
  {
    host: "better-skill-capped.com",
    visibility: "public",
    expectCsp: true,
    expectRobotsTxt: true,
    expectLlmsTxt: false,
    expectFaviconIco: true,
    expectReal404: true,
    checkWwwRedirect: true,
  },
  {
    host: "resume.sjer.red",
    visibility: "public",
    expectCsp: true,
    expectRobotsTxt: true,
    expectLlmsTxt: false,
    expectFaviconIco: true,
    expectReal404: true,
    checkWwwRedirect: false,
  },
  {
    host: "statically-typed.com",
    visibility: "public",
    expectCsp: true,
    expectRobotsTxt: true,
    expectLlmsTxt: false,
    expectFaviconIco: true,
    expectReal404: true,
    checkWwwRedirect: true,
  },
  {
    host: "webring.sjer.red",
    visibility: "public",
    expectCsp: true,
    expectRobotsTxt: false,
    expectLlmsTxt: false,
    expectFaviconIco: false,
    expectReal404: true,
    checkWwwRedirect: false,
  },
  {
    host: "design.scout-for-lol.com",
    visibility: "public",
    expectCsp: true,
    expectRobotsTxt: false,
    expectLlmsTxt: false,
    expectFaviconIco: false,
    expectReal404: true,
    checkWwwRedirect: false,
  },
  {
    host: "download.scout-for-lol.com",
    visibility: "public",
    expectCsp: true,
    expectRobotsTxt: false,
    expectLlmsTxt: false,
    expectFaviconIco: false,
    expectReal404: true,
    checkWwwRedirect: false,
  },

  // Hidden static sites (`disallowCrawlers: true` in `s3-static-sites/sites.ts`)
  {
    host: "beta.scout-for-lol.com",
    visibility: "hidden-static",
    expectCsp: true,
    expectRobotsTxt: true,
    expectLlmsTxt: false,
    expectFaviconIco: false,
    expectReal404: true,
    checkWwwRedirect: false,
  },
  {
    host: "ppl.glitter-boys.com",
    visibility: "hidden-static",
    expectCsp: true,
    expectRobotsTxt: true,
    expectLlmsTxt: false,
    expectFaviconIco: false,
    expectReal404: true,
    checkWwwRedirect: false,
  },
  {
    host: "stocks.sjer.red",
    visibility: "hidden-static",
    expectCsp: true,
    expectRobotsTxt: true,
    expectLlmsTxt: false,
    expectFaviconIco: false,
    expectReal404: true,
    checkWwwRedirect: false,
  },
  {
    // Public artifact blob host; no custom CSP, but origin suppresses crawlers.
    host: "public.sjer.red",
    visibility: "hidden-static",
    expectCsp: false,
    expectRobotsTxt: true,
    expectLlmsTxt: false,
    expectFaviconIco: false,
    expectReal404: true,
    checkWwwRedirect: false,
  },

  // Hidden companion web apps (HTML `<meta name="robots" content="noindex, nofollow">`)
  {
    host: "arcade.sjer.red",
    visibility: "hidden-app",
    expectCsp: false,
    expectRobotsTxt: false,
    expectLlmsTxt: false,
    expectFaviconIco: false,
    expectReal404: false,
    checkWwwRedirect: false,
  },
  {
    host: "streambot.sjer.red",
    visibility: "hidden-app",
    expectCsp: true,
    expectRobotsTxt: false,
    expectLlmsTxt: false,
    expectFaviconIco: false,
    expectReal404: false,
    checkWwwRedirect: false,
  },
];

/** Every live site-health probe target, validated once at load. */
export const SITE_HEALTH_TARGETS: readonly SiteHealthTarget[] = (() => {
  const targets = RAW_SITE_HEALTH_TARGETS.map((target) =>
    SiteHealthTargetSchema.parse(target),
  );
  const seen = new Set<string>();
  for (const { host } of targets) {
    if (seen.has(host)) {
      throw new Error(`Duplicate site-health probe host: ${host}`);
    }
    seen.add(host);
  }
  return targets;
})();
