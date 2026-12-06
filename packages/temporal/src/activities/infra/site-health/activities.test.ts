import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import { register } from "#observability/metrics.ts";
import {
  hasNoindexMetaTag,
  hasRobotsNoindexHeader,
  parseHstsMaxAge,
  type SiteHealthTarget,
} from "#shared/site-health/types.ts";
import {
  probeAllSiteHealthTargets,
  probeSiteHealthTarget,
  recordSiteHealthMetrics,
} from "./activities.ts";
import {
  NOT_FOUND_PROBE_PATH,
  SITE_HEALTH_USER_AGENT,
  type SiteHealthFetch,
} from "./checks.ts";

const FULL_PUBLIC_TARGET: SiteHealthTarget = {
  host: "example.test",
  visibility: "public",
  expectCsp: true,
  expectRobotsTxt: true,
  sitemapPath: "/sitemap-index.xml",
  expectLlmsTxt: true,
  expectFaviconIco: true,
  expectReal404: true,
  checkWwwRedirect: true,
};

const HIDDEN_STATIC_TARGET: SiteHealthTarget = {
  host: "hidden.example.test",
  visibility: "hidden-static",
  expectCsp: true,
  expectRobotsTxt: true,
  expectLlmsTxt: false,
  expectFaviconIco: false,
  expectReal404: true,
  checkWwwRedirect: false,
};

const HIDDEN_APP_TARGET: SiteHealthTarget = {
  host: "app.example.test",
  visibility: "hidden-app",
  expectCsp: true,
  expectRobotsTxt: false,
  expectLlmsTxt: false,
  expectFaviconIco: false,
  expectReal404: false,
  checkWwwRedirect: false,
};

const HEALTHY_HSTS = "max-age=31536000; includeSubDomains";
const HEALTHY_CSP = "default-src 'self'";

type MockRouteMap = Readonly<Record<string, () => Response>>;

function mockFetch(routes: MockRouteMap): SiteHealthFetch {
  return (url) => {
    const handler = routes[url];
    return handler === undefined
      ? Promise.reject(new Error(`Unexpected URL in test: ${url}`))
      : Promise.resolve(handler());
  };
}

function createLocalFixtureFetch(baseUrl: URL): SiteHealthFetch {
  return (url, init) => {
    const parsed = new URL(url);
    const localUrl = new URL(parsed.pathname, baseUrl);
    localUrl.searchParams.set("host", parsed.hostname);
    return fetch(localUrl.toString(), init);
  };
}

function healthyPublicRoutes(
  host = FULL_PUBLIC_TARGET.host,
  overrides: MockRouteMap = {},
): MockRouteMap {
  return {
    [`https://${host}/`]: () =>
      new Response("<html><body>ok</body></html>", {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "strict-transport-security": HEALTHY_HSTS,
          "content-security-policy": HEALTHY_CSP,
        },
      }),
    [`https://${host}/robots.txt`]: () =>
      new Response(
        `User-agent: *\nAllow: /\n\nSitemap: https://${host}/sitemap-index.xml\n`,
        {
          status: 200,
          headers: { "content-type": "text/plain; charset=utf-8" },
        },
      ),
    [`https://${host}/sitemap-index.xml`]: () =>
      new Response(
        `<?xml version="1.0" encoding="UTF-8"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></sitemapindex>`,
        {
          status: 200,
          headers: { "content-type": "application/xml" },
        },
      ),
    [`https://${host}/llms.txt`]: () =>
      new Response("# Example Site\n\nSummary for LLMs.\n", {
        status: 200,
        headers: { "content-type": "text/plain; charset=utf-8" },
      }),
    [`https://${host}/favicon.ico`]: () =>
      new Response(new Uint8Array([0, 0, 1, 0, 1, 0]), {
        status: 200,
        headers: { "content-type": "image/x-icon" },
      }),
    [`https://${host}${NOT_FOUND_PROBE_PATH}`]: () =>
      new Response("Not Found", { status: 404 }),
    [`https://www.${host}/`]: () =>
      new Response(null, {
        status: 301,
        headers: { location: `https://${host}/` },
      }),
    ...overrides,
  };
}

async function exposition(): Promise<string[]> {
  const text = await register.metrics();
  return text.split("\n").filter((line) => line.startsWith("site_health_"));
}

describe("header and HTML helpers", () => {
  test("parseHstsMaxAge parses valid max-age values", () => {
    expect(parseHstsMaxAge("max-age=31536000; includeSubDomains")).toBe(
      31_536_000,
    );
    expect(parseHstsMaxAge("includeSubDomains; MAX-AGE=86400")).toBe(86_400);
    expect(parseHstsMaxAge("includeSubDomains")).toBeUndefined();
    expect(parseHstsMaxAge(null)).toBeUndefined();
  });

  test("hasRobotsNoindexHeader detects noindex case-insensitively", () => {
    expect(hasRobotsNoindexHeader("noindex, nofollow")).toBe(true);
    expect(hasRobotsNoindexHeader("NOINDEX")).toBe(true);
    expect(hasRobotsNoindexHeader("index, follow")).toBe(false);
    expect(hasRobotsNoindexHeader(null)).toBe(false);
  });

  test("hasNoindexMetaTag detects robots noindex regardless of attribute order", () => {
    expect(
      hasNoindexMetaTag(
        '<head><meta name="robots" content="noindex, nofollow" /></head>',
      ),
    ).toBe(true);
    expect(
      hasNoindexMetaTag("<head><meta content='NOINDEX' name='robots'></head>"),
    ).toBe(true);
    expect(
      hasNoindexMetaTag(
        '<head><meta name="description" content="noindex text" /></head>',
      ),
    ).toBe(false);
  });
});

describe("probeSiteHealthTarget (public sites)", () => {
  test("passes every check for a healthy public site", async () => {
    const result = await probeSiteHealthTarget(
      FULL_PUBLIC_TARGET,
      mockFetch(healthyPublicRoutes()),
    );
    expect(result.failedChecks).toEqual([]);
    expect(result.checks.map((entry) => entry.check)).toEqual([
      "root_ok",
      "robots_ok",
      "sitemap_ok",
      "llms_ok",
      "favicon_ok",
      "not_found_ok",
      "www_redirect_ok",
    ]);
  });

  test("accepts empty Disallow: on public robots.txt and canonical sitemap override on aliases", async () => {
    const aliasTarget: SiteHealthTarget = {
      ...FULL_PUBLIC_TARGET,
      host: "alias.example.test",
      expectedRobotsSitemapUrl:
        "https://canonical.example.test/sitemap-index.xml",
      expectLlmsTxt: false,
      checkWwwRedirect: false,
    };
    const routes = healthyPublicRoutes(aliasTarget.host, {
      [`https://${aliasTarget.host}/robots.txt`]: () =>
        new Response(
          "User-agent: *\nDisallow:\n\nSitemap: https://canonical.example.test/sitemap-index.xml\n",
          { status: 200, headers: { "content-type": "text/plain" } },
        ),
    });
    const result = await probeSiteHealthTarget(aliasTarget, mockFetch(routes));
    expect(result.failedChecks).toEqual([]);
  });

  test("flags HSTS clamp (86400s), missing CSP, and unexpected noindex on public root", async () => {
    const clampedHsts = await probeSiteHealthTarget(
      FULL_PUBLIC_TARGET,
      mockFetch(
        healthyPublicRoutes(FULL_PUBLIC_TARGET.host, {
          [`https://${FULL_PUBLIC_TARGET.host}/`]: () =>
            new Response("ok", {
              status: 200,
              headers: {
                "strict-transport-security": "max-age=86400; includeSubDomains",
                "content-security-policy": HEALTHY_CSP,
              },
            }),
        }),
      ),
    );
    expect(clampedHsts.failedChecks).toEqual(["root_ok"]);

    const missingCsp = await probeSiteHealthTarget(
      FULL_PUBLIC_TARGET,
      mockFetch(
        healthyPublicRoutes(FULL_PUBLIC_TARGET.host, {
          [`https://${FULL_PUBLIC_TARGET.host}/`]: () =>
            new Response("ok", {
              status: 200,
              headers: { "strict-transport-security": HEALTHY_HSTS },
            }),
        }),
      ),
    );
    expect(missingCsp.failedChecks).toEqual(["root_ok"]);

    const leakedNoindex = await probeSiteHealthTarget(
      FULL_PUBLIC_TARGET,
      mockFetch(
        healthyPublicRoutes(FULL_PUBLIC_TARGET.host, {
          [`https://${FULL_PUBLIC_TARGET.host}/`]: () =>
            new Response("ok", {
              status: 200,
              headers: {
                "strict-transport-security": HEALTHY_HSTS,
                "content-security-policy": HEALTHY_CSP,
                "x-robots-tag": "noindex, nofollow",
              },
            }),
        }),
      ),
    );
    expect(leakedNoindex.failedChecks).toEqual(["root_ok"]);
  });

  test("rejects Cloudflare comment-only robots.txt stub and missing sitemap directive", async () => {
    const cloudflareStub = await probeSiteHealthTarget(
      FULL_PUBLIC_TARGET,
      mockFetch(
        healthyPublicRoutes(FULL_PUBLIC_TARGET.host, {
          [`https://${FULL_PUBLIC_TARGET.host}/robots.txt`]: () =>
            new Response("# Managed by Cloudflare Content Signals\n", {
              status: 200,
              headers: { "content-type": "text/plain" },
            }),
        }),
      ),
    );
    expect(cloudflareStub.failedChecks).toEqual(["robots_ok"]);

    const missingSitemap = await probeSiteHealthTarget(
      FULL_PUBLIC_TARGET,
      mockFetch(
        healthyPublicRoutes(FULL_PUBLIC_TARGET.host, {
          [`https://${FULL_PUBLIC_TARGET.host}/robots.txt`]: () =>
            new Response("User-agent: *\nAllow: /\n", {
              status: 200,
              headers: { "content-type": "text/plain" },
            }),
        }),
      ),
    );
    expect(missingSitemap.failedChecks).toEqual(["robots_ok"]);
  });

  test("catches 403 directory bugs, 200 SPA soft-404s, broken www redirects, empty llms/favicon, and invalid sitemap", async () => {
    const dir403 = await probeSiteHealthTarget(
      FULL_PUBLIC_TARGET,
      mockFetch(
        healthyPublicRoutes(FULL_PUBLIC_TARGET.host, {
          [`https://${FULL_PUBLIC_TARGET.host}${NOT_FOUND_PROBE_PATH}`]: () =>
            new Response("Forbidden", { status: 403 }),
        }),
      ),
    );
    expect(dir403.failedChecks).toEqual(["not_found_ok"]);

    const soft404 = await probeSiteHealthTarget(
      FULL_PUBLIC_TARGET,
      mockFetch(
        healthyPublicRoutes(FULL_PUBLIC_TARGET.host, {
          [`https://${FULL_PUBLIC_TARGET.host}${NOT_FOUND_PROBE_PATH}`]: () =>
            new Response("<html>SPA shell</html>", { status: 200 }),
        }),
      ),
    );
    expect(soft404.failedChecks).toEqual(["not_found_ok"]);

    const badWww = await probeSiteHealthTarget(
      FULL_PUBLIC_TARGET,
      mockFetch(
        healthyPublicRoutes(FULL_PUBLIC_TARGET.host, {
          [`https://www.${FULL_PUBLIC_TARGET.host}/`]: () =>
            new Response(null, {
              status: 302,
              headers: { location: `https://${FULL_PUBLIC_TARGET.host}/` },
            }),
        }),
      ),
    );
    expect(badWww.failedChecks).toEqual(["www_redirect_ok"]);

    const badDiscovery = await probeSiteHealthTarget(
      FULL_PUBLIC_TARGET,
      mockFetch(
        healthyPublicRoutes(FULL_PUBLIC_TARGET.host, {
          [`https://${FULL_PUBLIC_TARGET.host}/sitemap-index.xml`]: () =>
            new Response("<html>not xml</html>", {
              status: 200,
              headers: { "content-type": "text/html" },
            }),
          [`https://${FULL_PUBLIC_TARGET.host}/llms.txt`]: () =>
            new Response("   \n", { status: 200 }),
          [`https://${FULL_PUBLIC_TARGET.host}/favicon.ico`]: () =>
            new Response(new Uint8Array([]), { status: 200 }),
        }),
      ),
    );
    expect(badDiscovery.failedChecks).toEqual([
      "sitemap_ok",
      "llms_ok",
      "favicon_ok",
    ]);
  });
});

describe("probeSiteHealthTarget (hidden sites and errors)", () => {
  test("enforces X-Robots-Tag and Disallow: / on hidden-static sites", async () => {
    const pass = await probeSiteHealthTarget(
      HIDDEN_STATIC_TARGET,
      mockFetch({
        [`https://${HIDDEN_STATIC_TARGET.host}/`]: () =>
          new Response("ok", {
            status: 200,
            headers: {
              "strict-transport-security": HEALTHY_HSTS,
              "content-security-policy": HEALTHY_CSP,
              "x-robots-tag": "noindex, nofollow",
            },
          }),
        [`https://${HIDDEN_STATIC_TARGET.host}/robots.txt`]: () =>
          new Response("User-agent: *\nDisallow: /\n", {
            status: 200,
            headers: { "content-type": "text/plain; charset=utf-8" },
          }),
        [`https://${HIDDEN_STATIC_TARGET.host}${NOT_FOUND_PROBE_PATH}`]: () =>
          new Response("Not Found", { status: 404 }),
      }),
    );
    expect(pass.failedChecks).toEqual([]);

    const missingGuards = await probeSiteHealthTarget(
      HIDDEN_STATIC_TARGET,
      mockFetch({
        [`https://${HIDDEN_STATIC_TARGET.host}/`]: () =>
          new Response("ok", {
            status: 200,
            headers: {
              "strict-transport-security": HEALTHY_HSTS,
              "content-security-policy": HEALTHY_CSP,
            },
          }),
        [`https://${HIDDEN_STATIC_TARGET.host}/robots.txt`]: () =>
          new Response("User-agent: *\nAllow: /\n", {
            status: 200,
            headers: { "content-type": "text/plain" },
          }),
        [`https://${HIDDEN_STATIC_TARGET.host}${NOT_FOUND_PROBE_PATH}`]: () =>
          new Response("Not Found", { status: 404 }),
      }),
    );
    expect(missingGuards.failedChecks).toEqual(["root_ok", "robots_ok"]);
  });

  test("verifies HTML noindex meta tag via GET / on hidden-app targets", async () => {
    const methods: string[] = [];
    const result = await probeSiteHealthTarget(
      HIDDEN_APP_TARGET,
      (url, init) => {
        methods.push(init?.method ?? "GET");
        expect(url).toBe(`https://${HIDDEN_APP_TARGET.host}/`);
        return Promise.resolve(
          new Response(
            '<!doctype html><html><head><meta name="robots" content="noindex, nofollow" /></head></html>',
            {
              status: 200,
              headers: {
                "strict-transport-security": HEALTHY_HSTS,
                "content-security-policy": HEALTHY_CSP,
              },
            },
          ),
        );
      },
    );
    expect(methods).toEqual(["GET"]);
    expect(result.failedChecks).toEqual([]);
  });

  test("records network errors as failed checks instead of throwing", async () => {
    const result = await probeSiteHealthTarget(HIDDEN_APP_TARGET, () =>
      Promise.reject(new Error("ECONNREFUSED")),
    );
    expect(result.failedChecks).toEqual(["root_ok"]);
    expect(result.checks[0]?.detail).toContain("ECONNREFUSED");
  });
});

describe("Bun.serve HTTP fixture integration", () => {
  let server: ReturnType<typeof Bun.serve>;
  const observedUserAgents: string[] = [];

  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      fetch(request) {
        observedUserAgents.push(request.headers.get("user-agent") ?? "");
        const { pathname, searchParams } = new URL(request.url);
        const host = searchParams.get("host");

        if (host === "www.fixture.test" && pathname === "/") {
          return new Response(null, {
            status: 301,
            headers: { location: "https://fixture.test/" },
          });
        }
        if (pathname === "/") {
          return new Response("<html>ok</html>", {
            status: 200,
            headers: {
              "strict-transport-security": HEALTHY_HSTS,
              "content-security-policy": HEALTHY_CSP,
            },
          });
        }
        if (pathname === "/robots.txt") {
          return new Response(
            "User-agent: *\nAllow: /\n\nSitemap: https://fixture.test/sitemap.xml\n",
            {
              status: 200,
              headers: { "content-type": "text/plain; charset=utf-8" },
            },
          );
        }
        if (pathname === "/sitemap.xml") {
          return new Response(
            '<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>',
            { status: 200, headers: { "content-type": "text/xml" } },
          );
        }
        if (pathname === "/llms.txt") {
          return new Response("# Fixture\n", { status: 200 });
        }
        if (pathname === "/favicon.ico") {
          return new Response(new Uint8Array([0, 0, 1, 0]), { status: 200 });
        }
        return new Response("Not Found", { status: 404 });
      },
    });
  });

  afterAll(async () => {
    await server.stop(true);
  });

  test("probes a real local HTTP server end-to-end with manual redirects and custom User-Agent", async () => {
    const target: SiteHealthTarget = {
      ...FULL_PUBLIC_TARGET,
      host: "fixture.test",
      sitemapPath: "/sitemap.xml",
    };
    const result = await probeSiteHealthTarget(
      target,
      createLocalFixtureFetch(server.url),
    );
    expect(result.failedChecks).toEqual([]);
    expect(result.checks).toHaveLength(7);
    expect(
      observedUserAgents.every((ua) => ua === SITE_HEALTH_USER_AGENT),
    ).toBe(true);
  });
});

describe("probeAllSiteHealthTargets", () => {
  test("preserves target order, enforces bounded concurrency, and formats regressions", async () => {
    const targets: SiteHealthTarget[] = Array.from({ length: 12 }, (_, i) => ({
      ...HIDDEN_APP_TARGET,
      host: `site-${String(i)}.example.test`,
    }));
    let running = 0;
    let peak = 0;
    const fetchFn: SiteHealthFetch = async (url) => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      const fail = url.includes("site-3.");
      return new Response('<meta name="robots" content="noindex" />', {
        status: fail ? 500 : 200,
        headers: {
          "strict-transport-security": HEALTHY_HSTS,
          "content-security-policy": HEALTHY_CSP,
        },
      });
    };

    const report = await probeAllSiteHealthTargets(targets, fetchFn);
    expect(report.results.map((entry) => entry.site)).toEqual(
      targets.map((target) => target.host),
    );
    expect(peak).toBeLessThanOrEqual(5);
    expect(report.regressions).toEqual(["site-3.example.test:root_ok"]);
  });
});

describe("recordSiteHealthMetrics", () => {
  beforeEach(() => {
    register.resetMetrics();
  });

  test("publishes site_health_check_ok and site_health_last_run_timestamp_seconds and replaces stale series", async () => {
    const firstReport = await probeAllSiteHealthTargets(
      [FULL_PUBLIC_TARGET],
      mockFetch(
        healthyPublicRoutes(FULL_PUBLIC_TARGET.host, {
          [`https://${FULL_PUBLIC_TARGET.host}${NOT_FOUND_PROBE_PATH}`]: () =>
            new Response("Forbidden", { status: 403 }),
        }),
      ),
    );
    recordSiteHealthMetrics(firstReport, 1_700_000_000);

    const lines = await exposition();
    const workerLabel = 'component="temporal-worker"';
    expect(lines).toContain(
      `site_health_check_ok{site="example.test",check="root_ok",${workerLabel}} 1`,
    );
    expect(lines).toContain(
      `site_health_check_ok{site="example.test",check="not_found_ok",${workerLabel}} 0`,
    );
    expect(lines).toContain(
      `site_health_last_run_timestamp_seconds{site="example.test",${workerLabel}} 1700000000`,
    );

    const secondReport = await probeAllSiteHealthTargets(
      [HIDDEN_APP_TARGET],
      mockFetch({
        [`https://${HIDDEN_APP_TARGET.host}/`]: () =>
          new Response('<meta name="robots" content="noindex" />', {
            status: 200,
            headers: {
              "strict-transport-security": HEALTHY_HSTS,
              "content-security-policy": HEALTHY_CSP,
            },
          }),
      }),
    );
    recordSiteHealthMetrics(secondReport, 1_700_086_400);

    const updatedLines = await exposition();
    expect(
      updatedLines.some((line) => line.includes('site="example.test"')),
    ).toBe(false);
    expect(updatedLines).toContain(
      `site_health_check_ok{site="app.example.test",check="root_ok",${workerLabel}} 1`,
    );
    expect(updatedLines).toContain(
      `site_health_last_run_timestamp_seconds{site="app.example.test",${workerLabel}} 1700086400`,
    );
  });
});
