import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  checkCaddyOriginInvariants,
  checkCloudflareTofuInvariants,
  type CloudflareTofuConfig,
} from "./check-site-health-infra.ts";
import {
  checkDynamicServiceInvariants,
  checkStaticSiteSourceInvariants,
} from "./check-site-health-sources.ts";
import {
  checkInventoryCompleteness,
  runSiteHealthChecks,
} from "./check-site-health.ts";
import {
  SITE_HEALTH_POLICY,
  parseSiteHealthPolicy,
  type PlatformModel,
} from "./site-health-policy.ts";

describe("site-health static checks (live repository)", () => {
  test("passes all invariants on the current repository", async () => {
    const result = await runSiteHealthChecks();
    expect(result.errors).toEqual([]);
    expect(result.hostnameCount).toBe(SITE_HEALTH_POLICY.length);
  });
});

describe("checkInventoryCompleteness", () => {
  const sampleModel: PlatformModel = {
    publicRedirects: [{ hostname: "old.example.test" }],
    publicHostnames: [
      { hostname: "api.example.test", namespace: "app", service: "api" },
    ],
    staticSites: [
      {
        hostname: "example.test",
        bucket: "example",
        immutablePrefixes: ["_astro/"],
        aliases: ["alias.example.test"],
      },
    ],
  };

  test("fails closed when a platform-model hostname is missing from policy", () => {
    const partialPolicy = parseSiteHealthPolicy([
      {
        kind: "non-web",
        hostname: "api.example.test",
        reason: "API only",
      },
    ]);
    const errors = checkInventoryCompleteness(sampleModel, partialPolicy);
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining("example.test"),
        expect.stringContaining("alias.example.test"),
        expect.stringContaining("old.example.test"),
      ]),
    );
  });

  test("fails closed when policy contains an unknown or duplicate hostname", () => {
    const extraPolicy = parseSiteHealthPolicy([
      { kind: "non-web", hostname: "api.example.test", reason: "API" },
      { kind: "non-web", hostname: "api.example.test", reason: "dup" },
      { kind: "non-web", hostname: "example.test", reason: "site" },
      { kind: "non-web", hostname: "alias.example.test", reason: "alias" },
      { kind: "non-web", hostname: "ghost.example.test", reason: "stale" },
    ]);
    const errors = checkInventoryCompleteness(sampleModel, extraPolicy);
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining(
          "duplicate policy entry for hostname api.example.test",
        ),
        expect.stringContaining("ghost.example.test"),
      ]),
    );
  });
});

describe("checkCaddyOriginInvariants", () => {
  const policy = parseSiteHealthPolicy([
    {
      kind: "public-static",
      hostname: "pub.example.test",
      packageDir: "packages/pub",
      publicDir: "public",
      distDir: "packages/pub/dist",
      entrypoint: "index.html",
      astroConfig: null,
      robotsTxt: true,
      sitemap: null,
      llmsTxt: false,
      llmsFullTxt: false,
      faviconIco: true,
      appleTouchIcon: null,
      manifest: null,
      custom404: false,
      jsonLd: false,
      rss: false,
      cspRequired: true,
      canonicalOgTwitter: false,
      validateDist: true,
    },
    {
      kind: "hidden-static",
      hostname: "beta.example.test",
      cspRequired: true,
      disallowCrawlers: true,
    },
  ]);

  test("catches missing CSP, missing hidden-static crawler blocks, and accidental noindex on public-static", () => {
    const brokenCaddyfile = `
http://pub.example.test {
	header {
		X-Robots-Tag "noindex, nofollow"
	}
	handle /robots.txt {
		respond \`User-agent: *
Disallow: /
\` 200
	}
}

http://beta.example.test {
	header {
		X-Content-Type-Options "nosniff"
	}
}
`;
    const errors = checkCaddyOriginInvariants(brokenCaddyfile, policy);
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining(
          "pub.example.test must emit Content-Security-Policy",
        ),
        expect.stringContaining(
          "pub.example.test must not set disallowCrawlers",
        ),
        expect.stringContaining(
          "pub.example.test must not serve a Disallow-all /robots.txt",
        ),
        expect.stringContaining(
          "beta.example.test must emit Content-Security-Policy",
        ),
        expect.stringContaining(
          'beta.example.test must emit X-Robots-Tag "noindex, nofollow"',
        ),
        expect.stringContaining(
          "beta.example.test must serve handle /robots.txt with Disallow: /",
        ),
      ]),
    );
  });
});

describe("checkCloudflareTofuInvariants", () => {
  test("catches weak HSTS, missing www placeholder/redirect, and missing StaticCache ruleset", () => {
    const tofu: CloudflareTofuConfig = {
      resource: {
        cloudflare_zone: {
          example_test: { name: "example.test" },
        },
        cloudflare_zone_setting: {
          example_hsts: {
            setting_id: "security_header",
            zone_id: "${cloudflare_zone.example_test.id}",
            value: {
              strict_transport_security: {
                enabled: false,
                max_age: 3600,
              },
            },
          },
        },
        cloudflare_dns_record: {},
        cloudflare_ruleset: {},
      },
    };
    const model: PlatformModel = {
      publicRedirects: [],
      publicHostnames: [],
      staticSites: [
        {
          hostname: "example.test",
          bucket: "example",
          immutablePrefixes: ["_astro/"],
        },
      ],
    };

    const errors = checkCloudflareTofuInvariants(tofu, model, ["example.test"]);
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining("strict_transport_security.enabled = true"),
        expect.stringContaining(
          "strict_transport_security.max_age >= 31536000",
        ),
        expect.stringContaining("missing a proxied www placeholder DNS record"),
        expect.stringContaining(
          "missing an http_request_dynamic_redirect rule",
        ),
        expect.stringContaining("requires a StaticCache"),
      ]),
    );
  });
});

describe("checkDynamicServiceInvariants & checkStaticSiteSourceInvariants", () => {
  test("catches broken dynamic service configs and missing static site discovery files", async () => {
    const scratch = await mkdtemp(path.join(tmpdir(), "site-health-source-"));
    try {
      await mkdir(path.join(scratch, "packages/storm-forum/runtime"), {
        recursive: true,
      });
      await writeFile(
        path.join(scratch, "packages/storm-forum/runtime/nginx.conf"),
        `server {
          location ~ /\\. { return 404; }
          location = /.well-known/change-password { return 302 https://ts-mc.net/account/security; }
        }`,
      );
      await mkdir(path.join(scratch, "packages/hidden"), { recursive: true });
      await writeFile(
        path.join(scratch, "packages/hidden/index.html"),
        "<html><head><title>Hidden</title></head></html>",
      );
      await mkdir(path.join(scratch, "packages/pub/public"), {
        recursive: true,
      });
      await writeFile(
        path.join(scratch, "packages/pub/public/robots.txt"),
        "User-agent: *\nAllow: /\n",
      );
      await writeFile(
        path.join(scratch, "packages/pub/astro.config.ts"),
        "export default defineConfig({});",
      );
      await writeFile(
        path.join(scratch, "packages/pub/index.html"),
        "<html><head><title>Pub</title></head></html>",
      );

      const policy = parseSiteHealthPolicy([
        {
          kind: "public-dynamic",
          hostname: "ts-mc.net",
          packageDir: "packages/storm-forum",
          robotsTxt: true,
          sitemap: "/sitemap.xml",
          cspRequired: true,
          real404: true,
          changePasswordWellKnown: true,
        },
        {
          kind: "hidden-dynamic",
          hostname: "hidden.example.test",
          htmlEntrypoint: "packages/hidden/index.html",
        },
        {
          kind: "public-static",
          hostname: "pub.example.test",
          packageDir: "packages/pub",
          publicDir: "public",
          distDir: "packages/pub/dist",
          entrypoint: "index.html",
          astroConfig: "astro.config.ts",
          robotsTxt: true,
          sitemap: "/sitemap-index.xml",
          llmsTxt: true,
          llmsFullTxt: false,
          faviconIco: true,
          appleTouchIcon: "/apple-touch-icon.png",
          manifest: null,
          custom404: true,
          custom404Noindex: true,
          jsonLd: true,
          rss: false,
          cspRequired: true,
          canonicalOgTwitter: true,
          validateDist: true,
        },
      ]);

      const dynamicErrors = await checkDynamicServiceInvariants(
        scratch,
        policy,
      );
      expect(dynamicErrors).toEqual(
        expect.arrayContaining([
          expect.stringContaining("location = /robots.txt"),
          expect.stringContaining(
            String.raw`must appear before location ~ /\.`,
          ),
          expect.stringContaining("Content-Security-Policy"),
          expect.stringContaining("hidden.example.test"),
        ]),
      );

      const staticErrors = await checkStaticSiteSourceInvariants(
        scratch,
        policy,
      );
      expect(staticErrors).toEqual(
        expect.arrayContaining([
          expect.stringContaining(
            "Sitemap: https://pub.example.test/sitemap-index.xml",
          ),
          expect.stringContaining("favicon.ico"),
          expect.stringContaining("apple-touch-icon.png"),
          expect.stringContaining("@astrojs/sitemap"),
          expect.stringContaining("llms.txt"),
          expect.stringContaining("404.html"),
          expect.stringContaining('rel="canonical"'),
          expect.stringContaining("application/ld+json"),
        ]),
      );
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });
});
