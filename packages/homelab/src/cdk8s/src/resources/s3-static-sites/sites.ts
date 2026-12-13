import { platformModel, staticSite } from "homelab/src/platform-model.ts";
import type { StaticSiteConfig } from "@shepherdjerred/homelab/cdk8s/src/misc/s3-static-site.ts";
import { seaweedfsS3 } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";

/**
 * CSP for the Scout release bucket (`/`, `/app/`, and `/docs/`).
 *
 * - Starlight's docs runtime uses inline theme bootstrap code and Pagefind's
 *   WASM search worker, so the shared release policy also allows
 *   `'unsafe-inline'` and `'wasm-unsafe-eval'`.
 * - `script-src` allows PostHog Cloud's US asset host for the marketing-site
 *   bootstrap and the SPA's session-replay worker, plus the production
 *   Pinterest and Reddit marketing pixels.
 * - `connect-src` allows PostHog Cloud's US ingestion host for pageviews,
 *   autocapture, typed events, and session replay, plus Bugsink
 *   envelopes and the production Pinterest/Reddit pixels, including Reddit's
 *   event-ingestion host.
 * - `img-src` allows Data Dragon champion/item art, the Pinterest conversion
 *   beacon, `https://cdn.discordapp.com` for guild icons, `data:` for inlined
 *   icons + SVG report-query previews, and `blob:` for chart PNGs fetched with
 *   credentials and rendered via `URL.createObjectURL`
 *   (see `app/src/components/chart-image.tsx`).
 * - `worker-src 'self' blob:` lets the Monaco editor (report query studio) spawn
 *   its bundled, same-origin web worker (`/app/assets/editor.worker-*.js`); the
 *   `blob:` fallback covers Monaco's blob-wrapped worker path.
 * - `frame-src` allows the Pinterest conversion tag's hidden frame, and
 *   `form-action 'self' https://discord.com` covers the
 *   `/api/auth/discord/start` → `discord.com/oauth2/authorize` redirect chain.
 * - `frame-ancestors 'none'` blocks clickjacking; this matches the
 *   `X-Frame-Options: DENY` default.
 */
const scoutCsp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://j.sjer.red https://t.sjer.red https://s.pinimg.com https://www.redditstatic.com",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' https://cdn.discordapp.com https://ddragon.leagueoflegends.com https://ct.pinterest.com data: blob:",
  "connect-src 'self' https://j.sjer.red https://t.sjer.red https://logging.sjer.red https://bugsink.sjer.red https://ct.pinterest.com https://pixel-config.reddit.com https://events.reddit.com",
  "frame-src https://ct.pinterest.com",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self' https://discord.com",
].join("; ");

/**
 * CSP for the Scout Desktop release host. The root is a placeholder page with
 * inline styling; every other path is a download or a JSON feed.
 */
const scoutDesktopCsp = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

/**
 * CSP for the Scout Storybook catalogs.
 *
 * Deliberately not `scoutCsp`: the catalog talks to no analytics, no error
 * reporter, and no marketing pixel, so it gets a policy that says so.
 *
 * - `frame-ancestors 'self'` and `frame-src 'self'` are the load-bearing pair.
 *   Storybook's manager renders each story inside a same-origin iframe, which
 *   the `'none'` the other Scout sites use would block outright.
 * - `script-src` and `style-src` allow `'unsafe-inline'` because Storybook's
 *   manager and the pre-paint Scout theme bootstrap are both inline.
 * - Every asset — champion art, rank crests, fonts — is copied into the bucket
 *   by scoutAssetsPlugin, so `img-src`/`font-src` stay same-origin; `data:` and
 *   `blob:` cover inlined icons and canvas exports.
 */
const storybookCsp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-src 'self'",
  "frame-ancestors 'self'",
  "base-uri 'self'",
  "form-action 'none'",
].join("; ");

/**
 * Starlight's Pagefind search loads a same-origin WASM module in a web worker.
 * Mermaid diagrams are initialized by Astro's generated inline module script.
 * Keep the policy otherwise self-contained: the wiki uses only PostHog's US
 * asset and ingestion hosts in addition to its own assets.
 */
const wikiCsp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://j.sjer.red https://t.sjer.red",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' https://j.sjer.red https://t.sjer.red https://logging.sjer.red",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/** Same-origin homepage and Starlight docs, including Pagefind WASM search. */
const glitterBoysCsp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self' https://logging.sjer.red",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/**
 * CSP for the Storm docs site. Same shape as `wikiCsp`: Starlight's Pagefind
 * search loads a same-origin WASM module in a web worker, and the only
 * third party is PostHog through the managed proxy host. Preferences sync with
 * the forum at the apex through its credentialed, origin-scoped theme API.
 */
const tsMcDocsCsp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://j.sjer.red https://t.sjer.red",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' https://ts-mc.net data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' https://j.sjer.red https://t.sjer.red https://ts-mc.net https://logging.sjer.red",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/**
 * CSP for the shared landing-page host. Every item is a static page whose only
 * third parties are PostHog through the managed proxy host and, for items that
 * opt in, the Pinterest conversion tag (its `core.js`, beacon image, event
 * endpoint and hidden frame), with the same hosts as `scoutCsp`. Fonts and
 * images are same-origin build output.
 */
const landingPagesCsp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://j.sjer.red https://t.sjer.red https://s.pinimg.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' https://ct.pinterest.com data:",
  "font-src 'self'",
  "connect-src 'self' https://j.sjer.red https://t.sjer.red https://ct.pinterest.com https://logging.sjer.red",
  "frame-src https://ct.pinterest.com",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/**
 * CSP for `sjer.red`: Astro site with local fonts, same-origin blog videos,
 * first-party analytics (`t.sjer.red`, with legacy `j.sjer.red` during
 * transition), and Bugsink error reporting.
 */
const sjerRedCsp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://j.sjer.red https://t.sjer.red",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self'",
  "connect-src 'self' https://j.sjer.red https://t.sjer.red https://bugsink.sjer.red",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/**
 * CSP for `cook.sjer.red`: Astro marketing site with inline theme bootstrap
 * and first-party analytics (`t.sjer.red`, with legacy `j.sjer.red` during
 * transition).
 */
const cookCsp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://j.sjer.red https://t.sjer.red",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self' https://j.sjer.red https://t.sjer.red https://logging.sjer.red",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/** CSP for `cross-compilers.sjer.red`: self-contained Astro documentation site. */
const crossCompilersCsp = [
  "default-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/**
 * CSP for `better-skill-capped.com`: React SPA loading champion metadata/icons
 * from Data Dragon, course thumbnails/media from Skill Capped CDNs, PostHog
 * analytics, and Bugsink error reporting.
 */
const betterSkillCappedCsp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://j.sjer.red https://t.sjer.red",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' https://ddragon.leagueoflegends.com https://d20k8dfo6rtj2t.cloudfront.net https://ik.imagekit.io https://sc-video.skill-capped.com https://www.skill-capped.com data: blob:",
  "font-src 'self' data:",
  "media-src 'self' https://d20k8dfo6rtj2t.cloudfront.net https://sc-video.skill-capped.com",
  "connect-src 'self' https://j.sjer.red https://t.sjer.red https://bugsink.sjer.red https://ddragon.leagueoflegends.com",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/**
 * CSP for `resume.sjer.red`: embeds its own `resume.pdf` via `<embed>` (which
 * requires `object-src 'self'` and `frame-ancestors 'self'`, matching
 * `X-Frame-Options: SAMEORIGIN`) and loads first-party analytics.
 */
const resumeCsp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://j.sjer.red https://t.sjer.red",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self' https://j.sjer.red https://t.sjer.red",
  "worker-src 'self' blob:",
  "object-src 'self'",
  "base-uri 'self'",
  "form-action 'none'",
  "frame-ancestors 'self'",
].join("; ");

/** CSP for `statically-typed.com`: scriptless static page with local font and stylesheet. */
const staticallyTypedCsp = [
  "default-src 'none'",
  "style-src 'self'",
  "font-src 'self'",
  "img-src 'self' data:",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

/** CSP for `webring.sjer.red`: TypeDoc static site with first-party analytics. */
const webringCsp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://j.sjer.red https://t.sjer.red",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self' https://j.sjer.red https://t.sjer.red https://logging.sjer.red",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/** CSP for `stocks.sjer.red`: Astro dashboard loading Google Fonts and first-party analytics. */
const stocksCsp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://j.sjer.red https://t.sjer.red",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data:",
  "connect-src 'self' https://j.sjer.red https://t.sjer.red https://logging.sjer.red",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/** CSP for `ppl.glitter-boys.com`: D3 force-graph page with first-party analytics. */
const glitterPplCsp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://j.sjer.red https://t.sjer.red https://d3js.org",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self' https://j.sjer.red https://t.sjer.red https://logging.sjer.red",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const scoutDocsProbes = [
  {
    endpoint: "scoutql-sources",
    path: "/docs/reference/scoutql-sources/",
    module: "http_200_no_redirect",
  },
  {
    endpoint: "scoutql-filters",
    path: "/docs/reference/scoutql-filters/",
    module: "http_200_no_redirect",
  },
  {
    endpoint: "scoutql-functions",
    path: "/docs/reference/scoutql-functions/",
    module: "http_200_no_redirect",
  },
] as const satisfies NonNullable<StaticSiteConfig["probes"]>;

/**
 * What a site adds to the hostname, bucket and aliases the platform model
 * declares. `aliasRoots` names the bucket directory an alias serves at `/`;
 * an alias without one serves the bucket root, like the site.
 */
type SiteOptions = Omit<StaticSiteConfig, "hostname" | "bucket" | "aliases"> & {
  aliasRoots?: Readonly<Record<string, `/${string}/`>>;
};

/** The Scout site: the SPA and docs from the bucket, with API traffic to the stage backend. */
function scoutSite(stage: "prod" | "beta"): SiteOptions {
  const upstream = `scout-service-${stage}.scout-${stage}.svc.cluster.local:3000`;
  return {
    ...(stage === "beta" ? { disallowCrawlers: true } : {}),
    reverseProxies: [
      { path: "/api/healthz", upstream, rewriteTo: "/healthz" },
      { path: "/trpc*", upstream },
      { path: "/api/*", upstream },
    ],
    probes: [
      { endpoint: "app", path: "/app/", module: "http_2xx" },
      { endpoint: "docs", path: "/docs/", module: "http_2xx" },
      ...scoutDocsProbes,
      { endpoint: "healthz", path: "/api/healthz", module: "http_2xx" },
    ],
    spaFallbacks: [{ pathPrefix: "/app/*", fallbackPath: "/app/index.html" }],
    responseHeaders: { "Content-Security-Policy": scoutCsp },
  };
}

/**
 * Probes, proxies and headers by hostname. A site without an entry is served
 * with the defaults. The hostnames, their buckets and their order come from
 * `staticSites` in `platform-model.json`, which OpenTofu's DNS records and
 * buckets are held against.
 */
const SITE_OPTIONS: Readonly<Record<string, SiteOptions>> = {
  "statically-typed.com": {
    responseHeaders: { "Content-Security-Policy": staticallyTypedCsp },
  },
  "sjer.red": {
    probes: [{ endpoint: "rss", path: "/rss.xml", module: "rss_2xx" }],
    // sjer.red is HTTPS-everywhere via Cloudflare Tunnel for every site under
    // it, so lock the whole zone with includeSubDomains. Browsers honor this
    // header when served from the apex.
    responseHeaders: {
      "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
      "Content-Security-Policy": sjerRedCsp,
    },
  },
  "webring.sjer.red": {
    responseHeaders: { "Content-Security-Policy": webringCsp },
  },
  "resume.sjer.red": {
    responseHeaders: {
      "Content-Security-Policy": resumeCsp,
      "X-Frame-Options": "SAMEORIGIN",
    },
  },
  "scout-for-lol.com": scoutSite("prod"),
  "beta.scout-for-lol.com": scoutSite("beta"),
  "design.scout-for-lol.com": {
    probes: [
      // The manager shell is a thin loader; the preview is where a story
      // actually renders, so both are worth watching.
      { endpoint: "iframe", path: "/iframe.html" },
    ],
    responseHeaders: {
      "Content-Security-Policy": storybookCsp,
      // Storybook's manager renders every story inside a same-origin iframe, so
      // the DENY default would leave the catalog permanently blank.
      "X-Frame-Options": "SAMEORIGIN",
    },
  },
  // Scout Desktop installers and update feeds, published by an operator
  // (scripts/release); no site build writes here. Cache-Control is set per
  // object at upload: `/releases/<version>/...` is immutable, `/<channel>.json`
  // is `no-cache`. The host serves files to the updater and to download links,
  // never a page that loads anything, so the policy allows nothing.
  "download.scout-for-lol.com": {
    responseHeaders: { "Content-Security-Policy": scoutDesktopCsp },
  },
  "better-skill-capped.com": {
    // `/course/<uuid>` is a client-side TanStack Router route, so the bucket has
    // no object at that key. Without the fallback a shared course link or a
    // hard refresh gets the trailing-slash redirect and then a 404 page.
    spaFallbacks: [{ pathPrefix: "/course/*", fallbackPath: "/index.html" }],
    responseHeaders: { "Content-Security-Policy": betterSkillCappedCsp },
  },
  // Keep the old route through this release. The Cloudflare redirect is
  // applied after ArgoCD, so removing the binding here first would create a
  // window where the old CNAME reaches a tunnel with no route.
  "clauderon.com": {},
  "docs.ts-mc.net": {
    probes: [
      {
        endpoint: "sitemap",
        path: "/sitemap-index.xml",
        module: "http_2xx",
      },
      {
        endpoint: "world-downloads",
        path: "/world_downloads/",
        module: "http_200_no_redirect",
      },
      {
        endpoint: "world-archive-preview",
        path: "/world-archive/2026-10-04-v1/previews/asterism-2016-02/closeup.png",
        module: "http_200_no_redirect",
      },
    ],
    responseHeaders: { "Content-Security-Policy": tsMcDocsCsp },
  },
  "glitter-boys.com": {
    probes: [
      { endpoint: "docs", path: "/docs/", module: "http_200_no_redirect" },
    ],
    responseHeaders: { "Content-Security-Policy": glitterBoysCsp },
  },
  "ppl.glitter-boys.com": {
    disallowCrawlers: true,
    responseHeaders: { "Content-Security-Policy": glitterPplCsp },
  },
  "cook.sjer.red": {
    responseHeaders: { "Content-Security-Policy": cookCsp },
  },
  "cross-compilers.sjer.red": {
    responseHeaders: { "Content-Security-Policy": crossCompilersCsp },
  },
  "stocks.sjer.red": {
    disallowCrawlers: true,
    responseHeaders: { "Content-Security-Policy": stocksCsp },
  },
  // Shared host for landing and campaign pages; each item is a top-level route.
  "public.ts-mc.net": {
    probes: [
      {
        endpoint: "the-storm",
        path: "/the-storm/",
        module: "http_200_no_redirect",
      },
      {
        endpoint: "the-storm-about",
        path: "/the-storm/about/",
        module: "http_200_no_redirect",
      },
    ],
    responseHeaders: { "Content-Security-Policy": landingPagesCsp },
    // join.ts-mc.net is The Storm about page's own address: `/` answers with
    // the page and HTTP 200, so community posts link it without a redirect.
    aliasRoots: { "join.ts-mc.net": "/the-storm/about/" },
  },
  "wiki.sjer.red": {
    probes: [
      {
        endpoint: "sitemap",
        path: "/sitemap-index.xml",
        module: "http_2xx",
      },
    ],
    responseHeaders: { "Content-Security-Policy": wikiCsp },
  },
  // Public artifact host. PR screenshots are served from the `pr/assets/<n>/`
  // prefix; uploads go through `toolkit pr asset`.
  "public.sjer.red": {
    disallowCrawlers: true,
  },
};

// A site or alias is added in the model. Options for a hostname the model does
// not declare would otherwise be silently dropped.
for (const [hostname, options] of Object.entries(SITE_OPTIONS)) {
  const declared = staticSite(hostname).aliases ?? [];
  for (const alias of Object.keys(options.aliasRoots ?? {})) {
    if (!declared.includes(alias))
      throw new Error(
        `platform-model.json declares no alias ${alias} for static site ${hostname}`,
      );
  }
}

// DNS records for all sites are managed by OpenTofu (src/tofu/cloudflare/).
export const staticSites: StaticSiteConfig[] = platformModel.staticSites.map(
  ({ hostname, bucket, aliases }) => {
    const { aliasRoots, ...options } = SITE_OPTIONS[hostname] ?? {};
    return {
      hostname,
      bucket,
      ...(aliases === undefined
        ? {}
        : {
            aliases: aliases.map((alias) => {
              const rootPath = aliasRoots?.[alias];
              return rootPath === undefined
                ? { hostname: alias }
                : { hostname: alias, rootPath };
            }),
          }),
      ...options,
    };
  },
);

// In-cluster SeaweedFS S3 gateway. Caddy/s3proxy runs in this cluster, so it must
// reach SeaweedFS directly via the Kubernetes service — NOT via the public
// `https://seaweedfs.sjer.red` Cloudflare ingress, which hairpins every asset fetch
// out to Cloudflare and back. That hairpin doubled latency, made internal serving
// depend on Cloudflare being up, and is a SigV4-behind-a-reverse-proxy hazard
// (intermittent `SignatureDoesNotMatch` 403s → broken assets that need a refresh).
// This matches the canonical internal endpoint used by scout and temporal.
export const S3_ENDPOINT = seaweedfsS3.endpoint;
export const S3_CREDENTIALS_SECRET_NAME = "seaweedfs-s3-credentials";
/** Public IndexNow verification key served at `/<key>.txt` on indexable sites. */
export const INDEXNOW_KEY = "cf4850de621ae187da7b7a92a827afd1"; // gitleaks:allow — public IndexNow verification token served at /<key>.txt
