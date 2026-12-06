import {
  WebInsightsBingTargetSchema,
  WebInsightsCloudflareHostTargetSchema,
  WebInsightsGscTargetSchema,
  WebInsightsPsiTargetSchema,
  type WebInsightsBingTarget,
  type WebInsightsCloudflareHostTarget,
  type WebInsightsGscTarget,
  type WebInsightsPsiTarget,
} from "#shared/web-insights/types.ts";

/**
 * All 9 verified apex domains across Google Search Console (`sc-domain:*`) and
 * Bing Webmaster Tools (`https://<domain>/`).
 */
export const WEB_INSIGHTS_VERIFIED_DOMAINS: readonly string[] = [
  "better-skill-capped.com",
  "discord-plays-pokemon.com",
  "glitter-boys.com",
  "jerredshepherd.com",
  "scout-for-lol.com",
  "shepherdjerred.com",
  "sjer.red",
  "statically-typed.com",
  "ts-mc.net",
];

/**
 * Static sites in `platform-model.json` intentionally excluded from public
 * Cloudflare AI-bot monitoring (retired redirects or hidden/noindex hosts).
 */
export const WEB_INSIGHTS_EXCLUDED_STATIC_SITES: ReadonlySet<string> = new Set([
  "clauderon.com",
  "beta.scout-for-lol.com",
  "ppl.glitter-boys.com",
  "stocks.sjer.red",
  "public.sjer.red",
]);

function assertUniqueKeys<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
  label: string,
): readonly T[] {
  const seen = new Set<string>();
  for (const item of items) {
    const key = keyOf(item);
    if (seen.has(key)) {
      throw new Error(`Duplicate web-insights ${label}: ${key}`);
    }
    seen.add(key);
  }
  return items;
}

export const WEB_INSIGHTS_GSC_TARGETS: readonly WebInsightsGscTarget[] =
  assertUniqueKeys(
    WEB_INSIGHTS_VERIFIED_DOMAINS.map((site) =>
      WebInsightsGscTargetSchema.parse({
        site,
        propertyUrl: `sc-domain:${site}`,
      }),
    ),
    (target) => target.site,
    "GSC site",
  );

export const WEB_INSIGHTS_BING_TARGETS: readonly WebInsightsBingTarget[] =
  assertUniqueKeys(
    WEB_INSIGHTS_VERIFIED_DOMAINS.map((site) =>
      WebInsightsBingTargetSchema.parse({
        site,
        siteUrl: `https://${site}/`,
      }),
    ),
    (target) => target.site,
    "Bing site",
  );

const RAW_CLOUDFLARE_HOSTS: readonly WebInsightsCloudflareHostTarget[] = [
  // sjer.red zone (public static sites)
  { host: "sjer.red", zone: "sjer.red" },
  { host: "wiki.sjer.red", zone: "sjer.red" },
  { host: "cook.sjer.red", zone: "sjer.red" },
  { host: "cross-compilers.sjer.red", zone: "sjer.red" },
  { host: "resume.sjer.red", zone: "sjer.red" },
  { host: "webring.sjer.red", zone: "sjer.red" },

  // scout-for-lol.com zone
  { host: "scout-for-lol.com", zone: "scout-for-lol.com" },
  { host: "design.scout-for-lol.com", zone: "scout-for-lol.com" },
  { host: "download.scout-for-lol.com", zone: "scout-for-lol.com" },

  // ts-mc.net zone (public static + dynamic sites)
  { host: "ts-mc.net", zone: "ts-mc.net" },
  { host: "docs.ts-mc.net", zone: "ts-mc.net" },
  { host: "stats.ts-mc.net", zone: "ts-mc.net" },
  { host: "public.ts-mc.net", zone: "ts-mc.net" },
  { host: "join.ts-mc.net", zone: "ts-mc.net" },

  // Standalone public static zones
  { host: "glitter-boys.com", zone: "glitter-boys.com" },
  { host: "better-skill-capped.com", zone: "better-skill-capped.com" },
  { host: "statically-typed.com", zone: "statically-typed.com" },
];

export const WEB_INSIGHTS_CLOUDFLARE_HOSTS: readonly WebInsightsCloudflareHostTarget[] =
  assertUniqueKeys(
    RAW_CLOUDFLARE_HOSTS.map((target) =>
      WebInsightsCloudflareHostTargetSchema.parse(target),
    ),
    (target) => target.host,
    "Cloudflare host",
  );

const RAW_PSI_TARGETS: readonly WebInsightsPsiTarget[] = [
  { site: "sjer.red", url: "https://sjer.red/", strategy: "mobile" },
  {
    site: "scout-for-lol.com",
    url: "https://scout-for-lol.com/",
    strategy: "mobile",
  },
  { site: "ts-mc.net", url: "https://ts-mc.net/", strategy: "mobile" },
  {
    site: "docs.ts-mc.net",
    url: "https://docs.ts-mc.net/",
    strategy: "mobile",
  },
  {
    site: "better-skill-capped.com",
    url: "https://better-skill-capped.com/",
    strategy: "mobile",
  },
  {
    site: "glitter-boys.com",
    url: "https://glitter-boys.com/",
    strategy: "mobile",
  },
];

export const WEB_INSIGHTS_PSI_TARGETS: readonly WebInsightsPsiTarget[] =
  assertUniqueKeys(
    RAW_PSI_TARGETS.map((target) => WebInsightsPsiTargetSchema.parse(target)),
    (target) => target.site,
    "PSI site",
  );
