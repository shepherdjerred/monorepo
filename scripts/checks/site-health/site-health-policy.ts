import { z } from "zod";

export const PublicStaticSitePolicySchema = z.strictObject({
  kind: z.literal("public-static"),
  hostname: z.string().min(1),
  aliasOf: z.string().min(1).optional(),
  packageDir: z.string().min(1),
  publicDir: z.string().min(1).nullable().default("public"),
  distDir: z.string().min(1),
  entrypoint: z.string().min(1).nullable().default(null),
  astroConfig: z.string().min(1).nullable().default(null),
  starlight: z.boolean().default(false),
  astroSeo: z.boolean().default(false),
  robotsTxt: z.boolean().default(true),
  sitemap: z.string().startsWith("/").nullable().default(null),
  externalSitemapPaths: z.array(z.string().startsWith("/")).optional(),
  llmsTxt: z.boolean().default(false),
  llmsFullTxt: z.boolean().default(false),
  faviconIco: z.boolean().default(true),
  appleTouchIcon: z.string().startsWith("/").nullable().default(null),
  manifest: z.string().startsWith("/").nullable().default(null),
  custom404: z.boolean().default(true),
  custom404Noindex: z.boolean().default(false),
  jsonLd: z.boolean().default(false),
  jsonLdPage: z.string().min(1).optional(),
  rss: z.boolean().default(false),
  cspRequired: z.boolean().default(true),
  canonicalOgTwitter: z.boolean().default(true),
  descriptionRequired: z.boolean().default(true),
  ogDescriptionRequired: z.boolean().default(true),
  twitterCardPage: z.string().min(1).optional(),
  rootNoindex: z.boolean().default(false),
  validateDist: z.boolean().default(true),
});

export const PublicDynamicSitePolicySchema = z.strictObject({
  kind: z.literal("public-dynamic"),
  hostname: z.string().min(1),
  packageDir: z.string().min(1),
  robotsTxt: z.boolean(),
  sitemap: z.string().startsWith("/").nullable(),
  cspRequired: z.boolean(),
  real404: z.boolean(),
  changePasswordWellKnown: z.boolean(),
});

export const HiddenStaticSitePolicySchema = z.strictObject({
  kind: z.literal("hidden-static"),
  hostname: z.string().min(1),
  cspRequired: z.boolean(),
  disallowCrawlers: z.literal(true),
});

export const HiddenDynamicSitePolicySchema = z.strictObject({
  kind: z.literal("hidden-dynamic"),
  hostname: z.string().min(1),
  htmlEntrypoint: z.string().min(1),
});

export const NonWebSitePolicySchema = z.strictObject({
  kind: z.literal("non-web"),
  hostname: z.string().min(1),
  reason: z.string().min(1),
  cspRequired: z.boolean().optional(),
});

export const SiteHealthPolicyEntrySchema = z.discriminatedUnion("kind", [
  PublicStaticSitePolicySchema,
  PublicDynamicSitePolicySchema,
  HiddenStaticSitePolicySchema,
  HiddenDynamicSitePolicySchema,
  NonWebSitePolicySchema,
]);

export const SiteHealthPolicySchema = z.array(SiteHealthPolicyEntrySchema);

export type PublicStaticSitePolicy = z.infer<
  typeof PublicStaticSitePolicySchema
>;
export type SiteHealthPolicyEntry = z.infer<typeof SiteHealthPolicyEntrySchema>;

export const PlatformModelSchema = z.object({
  publicRedirects: z.array(z.object({ hostname: z.string().min(1) })),
  publicHostnames: z.array(
    z.object({
      hostname: z.string().min(1),
      namespace: z.string().min(1),
      service: z.string().min(1),
    }),
  ),
  staticSites: z.array(
    z.object({
      hostname: z.string().min(1),
      bucket: z.string().min(1),
      immutablePrefixes: z.array(z.string()),
      aliases: z.array(z.string().min(1)).optional(),
    }),
  ),
});

export type PlatformModel = z.infer<typeof PlatformModelSchema>;

export const ACTIVE_APEX_DOMAINS = [
  "sjer.red",
  "scout-for-lol.com",
  "ts-mc.net",
  "glitter-boys.com",
  "better-skill-capped.com",
  "statically-typed.com",
] as const;

export function parseSiteHealthPolicy(
  raw: readonly z.input<typeof SiteHealthPolicyEntrySchema>[],
): readonly SiteHealthPolicyEntry[] {
  return SiteHealthPolicySchema.parse(raw);
}

/**
 * Fail-closed classification of every hostname declared in
 * `packages/homelab/src/platform-model.json` (`staticSites`, `aliases`,
 * `publicHostnames`, and `publicRedirects`).
 */
export const SITE_HEALTH_POLICY: readonly SiteHealthPolicyEntry[] =
  parseSiteHealthPolicy([
    // Public static sites
    {
      kind: "public-static",
      hostname: "statically-typed.com",
      packageDir: "packages/statically-typed",
      publicDir: "src",
      distDir: "packages/statically-typed/dist",
      entrypoint: "src/index.html",
      custom404Noindex: true,
      canonicalOgTwitter: false,
      descriptionRequired: false,
      ogDescriptionRequired: false,
    },
    {
      kind: "public-static",
      hostname: "sjer.red",
      packageDir: "packages/sjer.red",
      distDir: "packages/sjer.red/dist",
      entrypoint: "src/layouts/BaseLayout.astro",
      astroConfig: "astro.config.ts",
      astroSeo: true,
      sitemap: "/sitemap-index.xml",
      llmsTxt: true,
      llmsFullTxt: true,
      appleTouchIcon: "/apple-touch-icon.png",
      manifest: "/site.webmanifest",
      jsonLd: true,
      rss: true,
      descriptionRequired: false,
      ogDescriptionRequired: false,
    },
    {
      kind: "public-static",
      hostname: "webring.sjer.red",
      packageDir: "packages/webring",
      publicDir: null,
      distDir: "packages/webring/docs",
      robotsTxt: false,
      faviconIco: false,
      custom404: false,
      canonicalOgTwitter: false,
      descriptionRequired: false,
      ogDescriptionRequired: false,
      validateDist: false,
    },
    {
      kind: "public-static",
      hostname: "resume.sjer.red",
      packageDir: "packages/resume",
      publicDir: ".",
      distDir: "packages/resume/dist",
      entrypoint: "index.html",
      appleTouchIcon: "/apple-touch-icon.png",
    },
    {
      kind: "public-static",
      hostname: "scout-for-lol.com",
      packageDir: "packages/scout-for-lol/packages/frontend",
      distDir: "packages/scout-for-lol/packages/frontend/dist",
      entrypoint: "src/components/layout/SeoHead.astro",
      astroConfig: "astro.config.mjs",
      sitemap: "/sitemap-index.xml",
      externalSitemapPaths: ["/docs/sitemap-index.xml"],
      llmsTxt: true,
      appleTouchIcon: "/apple-touch-icon.png",
      manifest: "/site.webmanifest",
      custom404Noindex: true,
      jsonLd: true,
    },
    {
      kind: "public-static",
      hostname: "design.scout-for-lol.com",
      packageDir: "packages/scout-for-lol",
      publicDir: null,
      distDir: "packages/scout-for-lol/storybook-site",
      robotsTxt: false,
      faviconIco: false,
      custom404: false,
      canonicalOgTwitter: false,
      descriptionRequired: false,
      ogDescriptionRequired: false,
      validateDist: false,
    },
    {
      kind: "public-static",
      hostname: "better-skill-capped.com",
      packageDir: "packages/better-skill-capped",
      distDir: "packages/better-skill-capped/dist",
      entrypoint: "index.html",
      appleTouchIcon: "/logo192.png",
      manifest: "/manifest.json",
      custom404Noindex: true,
    },
    {
      kind: "public-static",
      hostname: "docs.ts-mc.net",
      packageDir: "packages/ts-mc-docs",
      distDir: "packages/ts-mc-docs/dist",
      entrypoint: "astro.config.ts",
      astroConfig: "astro.config.ts",
      starlight: true,
      sitemap: "/sitemap-index.xml",
      llmsTxt: true,
      llmsFullTxt: true,
      appleTouchIcon: "/storm/brand/icon-180.png",
      manifest: "/storm/brand/site.webmanifest",
    },
    {
      kind: "public-static",
      hostname: "glitter-boys.com",
      packageDir: "packages/glitter-boys",
      distDir: "packages/glitter-boys/dist",
      entrypoint: "src/pages/index.astro",
      astroConfig: "astro.config.ts",
      starlight: true,
      sitemap: "/sitemap-index.xml",
      appleTouchIcon: "/apple-touch-icon.png",
      manifest: "/site.webmanifest",
    },
    {
      kind: "public-static",
      hostname: "cook.sjer.red",
      packageDir: "packages/cooklang-rich-preview",
      distDir: "packages/cooklang-rich-preview/dist",
      entrypoint: "src/layouts/Layout.astro",
      astroConfig: "astro.config.ts",
      sitemap: "/sitemap-index.xml",
      appleTouchIcon: "/apple-touch-icon.png",
      custom404Noindex: true,
      jsonLd: true,
    },
    {
      kind: "public-static",
      hostname: "cross-compilers.sjer.red",
      packageDir: "packages/cross-compilers-site",
      distDir: "packages/cross-compilers-site/dist",
      entrypoint: "src/layouts/Layout.astro",
      astroConfig: "astro.config.mjs",
      sitemap: "/sitemap-index.xml",
      appleTouchIcon: "/apple-touch-icon.png",
      custom404Noindex: true,
      jsonLd: true,
    },
    {
      kind: "public-static",
      hostname: "public.ts-mc.net",
      packageDir: "packages/landing-pages",
      distDir: "packages/landing-pages/dist",
      entrypoint: "src/layouts/Base.astro",
      astroConfig: "astro.config.ts",
      sitemap: "/sitemap-index.xml",
      appleTouchIcon: "/apple-touch-icon.png",
      custom404Noindex: true,
      jsonLd: true,
      jsonLdPage: "the-storm/about/index.html",
      twitterCardPage: "the-storm/index.html",
      rootNoindex: true,
    },
    {
      kind: "public-static",
      hostname: "join.ts-mc.net",
      aliasOf: "public.ts-mc.net",
      packageDir: "packages/landing-pages",
      distDir: "packages/landing-pages/dist",
      entrypoint: "src/layouts/Base.astro",
      astroConfig: "astro.config.ts",
      sitemap: "/sitemap-index.xml",
      appleTouchIcon: "/apple-touch-icon.png",
      custom404Noindex: true,
      jsonLd: true,
      validateDist: false,
    },
    {
      kind: "public-static",
      hostname: "wiki.sjer.red",
      packageDir: "packages/docs/wiki",
      distDir: "packages/docs/wiki/dist",
      entrypoint: "astro.config.ts",
      astroConfig: "astro.config.ts",
      starlight: true,
      sitemap: "/sitemap-index.xml",
      llmsTxt: true,
      llmsFullTxt: true,
      appleTouchIcon: "/apple-touch-icon.png",
      manifest: "/site.webmanifest",
    },

    // Public dynamic sites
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
      kind: "public-dynamic",
      hostname: "stats.ts-mc.net",
      packageDir: "packages/storm-stats",
      robotsTxt: true,
      sitemap: null,
      cspRequired: true,
      real404: true,
      changePasswordWellKnown: false,
    },

    // Hidden static sites
    {
      kind: "hidden-static",
      hostname: "beta.scout-for-lol.com",
      cspRequired: true,
      disallowCrawlers: true,
    },
    {
      kind: "hidden-static",
      hostname: "ppl.glitter-boys.com",
      cspRequired: true,
      disallowCrawlers: true,
    },
    {
      kind: "hidden-static",
      hostname: "stocks.sjer.red",
      cspRequired: true,
      disallowCrawlers: true,
    },
    {
      kind: "hidden-static",
      hostname: "public.sjer.red",
      cspRequired: false,
      disallowCrawlers: true,
    },

    // Hidden dynamic sites
    {
      kind: "hidden-dynamic",
      hostname: "arcade.sjer.red",
      htmlEntrypoint: "packages/arcade/packages/frontend/index.html",
    },
    {
      kind: "hidden-dynamic",
      hostname: "streambot.sjer.red",
      htmlEntrypoint: "packages/streambot/src/web/client/index.html",
    },
    {
      kind: "hidden-dynamic",
      hostname: "account.ts-mc.net",
      htmlEntrypoint: "packages/storm-account/index.html",
    },

    // Non-web services, webhooks, APIs, third-party apps, retired hosts
    {
      kind: "non-web",
      hostname: "argocd.sjer.red",
      reason: "Third-party ArgoCD GitOps control plane",
    },
    {
      kind: "non-web",
      hostname: "bluemap.ts-mc.net",
      reason: "Cloudflare redirect to LiveMap",
    },
    {
      kind: "non-web",
      hostname: "bugsink.sjer.red",
      reason: "Third-party Bugsink error ingestion endpoint",
    },
    {
      kind: "non-web",
      hostname: "clauderon.com",
      reason: "Retired static site pending Cloudflare redirect cutover",
    },
    {
      kind: "non-web",
      hostname: "download.scout-for-lol.com",
      reason:
        "Binary downloads and desktop updater feeds; no web package source",
      cspRequired: true,
    },
    {
      kind: "non-web",
      hostname: "feeds.sjer.red",
      reason: "Private RSS reader service",
    },
    {
      kind: "non-web",
      hostname: "homeassistant.sjer.red",
      reason: "Third-party Home Assistant portal",
    },
    {
      kind: "non-web",
      hostname: "launcher.glitter-boys.com",
      reason: "Glitter Boys desktop launcher API service",
    },
    {
      kind: "non-web",
      hostname: "livemap.ts-mc.net",
      reason: "Minecraft LiveMap viewer and tile API served by the game server",
    },
    {
      kind: "non-web",
      hostname: "logging.sjer.red",
      reason: "First-party Errors ingestion endpoint",
    },
    {
      kind: "non-web",
      hostname: "overseerr.sjer.red",
      reason: "Cloudflare redirect to Seerr",
    },
    {
      kind: "non-web",
      hostname: "plex.sjer.red",
      reason: "Third-party Plex Media Server",
    },
    {
      kind: "non-web",
      hostname: "pr-bot.sjer.red",
      reason: "GitHub webhook receiver for Temporal worker",
    },
    {
      kind: "non-web",
      hostname: "seerr.sjer.red",
      reason: "Third-party Seerr media request portal",
    },
    {
      kind: "non-web",
      hostname: "t.sjer.red",
      reason: "First-party analytics ingestion endpoint",
    },
    {
      kind: "non-web",
      hostname: "temporal-agent-tasks.sjer.red",
      reason: "Temporal agent-tasks webhook endpoint",
    },
    {
      kind: "non-web",
      hostname: "temporal-sleep.sjer.red",
      reason: "Temporal sleep webhook endpoint",
    },
    {
      kind: "non-web",
      hostname: "woodpecker.sjer.red",
      reason: "Third-party Woodpecker CI UI and webhook receiver",
    },
    {
      kind: "non-web",
      hostname: "xcode-cloud-webhook.sjer.red",
      reason: "Xcode Cloud build webhook receiver for Temporal worker",
    },
  ]);

const POLICY_BY_HOSTNAME = new Map<string, SiteHealthPolicyEntry>(
  SITE_HEALTH_POLICY.map((entry) => [entry.hostname, entry]),
);

export function getSiteHealthPolicy(
  hostname: string,
): SiteHealthPolicyEntry | undefined {
  return POLICY_BY_HOSTNAME.get(hostname);
}

export function shouldValidateBuiltSite(hostname: string): boolean {
  const entry = getSiteHealthPolicy(hostname);
  return entry?.kind === "public-static" && entry.validateDist;
}

export function collectPlatformModelHostnames(
  model: PlatformModel,
): Set<string> {
  const hostnames = new Set<string>();
  for (const route of [...model.publicHostnames, ...model.publicRedirects]) {
    hostnames.add(route.hostname);
  }
  for (const site of model.staticSites) {
    hostnames.add(site.hostname);
    for (const alias of site.aliases ?? []) {
      hostnames.add(alias);
    }
  }
  return hostnames;
}
