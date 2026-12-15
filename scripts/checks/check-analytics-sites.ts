import { z } from "zod";
import { parseAnalyticsRegistry } from "../lib/scout/scout-analytics-config.ts";

const root = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
const registryPath = `${root}/config/analytics-sites.json`;

const RETIRED_POSTHOG_MARKERS = [
  "us.i.posthog.com",
  "us-assets.i.posthog.com",
  "us.posthog.com",
  "j.sjer.red",
  "posthog-js",
  "posthog-node",
  "window.posthog",
  "/static/array.js",
] as const;

function assertNoRetiredPostHogMarkers(path: string, source: string): void {
  for (const marker of RETIRED_POSTHOG_MARKERS) {
    if (source.includes(marker)) {
      throw new Error(
        `${path} must not reference retired PostHog marker ${marker}`,
      );
    }
  }
}

type StaticTrackerSpec = {
  readonly path: string;
  readonly hostname: string;
  readonly tokenConfigPath?: string;
  readonly entrypoint?: string;
  readonly wiring?: RegExp;
  readonly requireSpa?: boolean;
  readonly requirePageKeyAttr?: boolean;
  readonly extraChecks?: readonly string[];
};

const staticTrackers: readonly StaticTrackerSpec[] = [
  {
    path: "packages/sjer.red/src/layouts/BaseLayout.astro",
    hostname: "sjer.red",
    tokenConfigPath: "packages/sjer.red/astro.config.ts",
    requireSpa: true,
  },
  {
    path: "packages/resume/index.html",
    hostname: "resume.sjer.red",
  },
  {
    path: "packages/webring/analytics.js",
    entrypoint: "packages/webring/typedoc.json",
    hostname: "webring.sjer.red",
    wiring: /"customJs"\s*:\s*["'][^"']*analytics\.js["']/,
  },
  {
    path: "packages/better-skill-capped/index.html",
    hostname: "better-skill-capped.com",
    requireSpa: true,
  },
  {
    path: "packages/cooklang-rich-preview/src/layouts/Layout.astro",
    hostname: "cook.sjer.red",
    tokenConfigPath: "packages/cooklang-rich-preview/astro.config.ts",
  },
  {
    path: "packages/stocks-sjer-red/src/layouts/Layout.astro",
    hostname: "stocks.sjer.red",
    tokenConfigPath: "packages/stocks-sjer-red/astro.config.ts",
  },
  {
    path: "packages/docs/wiki/astro.config.ts",
    hostname: "wiki.sjer.red",
  },
  {
    path: "packages/glitter/public/index.html",
    hostname: "ppl.glitter-boys.com",
  },
  {
    path: "packages/ts-mc-docs/astro.config.ts",
    hostname: "docs.ts-mc.net",
  },
  {
    path: "packages/landing-pages/src/layouts/Base.astro",
    hostname: "public.ts-mc.net",
    tokenConfigPath: "packages/landing-pages/astro.config.ts",
    requirePageKeyAttr: true,
  },
  {
    path: "packages/storm-forum/assets/analytics.js",
    entrypoint: "packages/storm-forum/addon/Storm/Forum/_data/templates.xml",
    hostname: "ts-mc.net",
    wiring: /<script[^>]+\bsrc="[^"\n]*styles\/storm\/analytics\.js/,
    extraChecks: [
      'window.location.hostname !== "ts-mc.net"',
      "storm:server-address-copied",
      "window.sjAnalytics.capture",
    ],
  },
];

const registry = parseAnalyticsRegistry(
  JSON.parse(await Bun.file(registryPath).text()) as unknown,
);

const scoutMarketing = registry.sites.find(
  (site) => site.key === "scout-prod",
)?.marketing;
if (scoutMarketing === undefined) {
  throw new Error("Scout marketing identifiers are required");
}

// The Storm's portal and its landing page share Scout's advertiser tag.
const stormPinterestTrackers = [
  {
    path: "packages/storm-forum/assets/pinterest.js",
    entrypoint: "packages/storm-forum/addon/Storm/Forum/_data/templates.xml",
    wiring: /<script[^>]+\bsrc="[^"\n]*styles\/storm\/pinterest\.js/,
  },
  {
    path: "packages/landing-pages/public/the-storm/pinterest.js",
    entrypoint: "packages/landing-pages/src/items/the-storm/Layout.astro",
    wiring: /<script[^>]+\bsrc=["']\/the-storm\/pinterest\.js["']/,
  },
] as const;

for (const tracker of stormPinterestTrackers) {
  const source = await Bun.file(`${root}/${tracker.path}`).text();
  if (
    !source.includes(
      `window.pintrk("load", "${scoutMarketing.pinterestTagId}")`,
    )
  ) {
    throw new Error(
      `${tracker.path} must use the existing shared Pinterest tag`,
    );
  }
  if (
    !tracker.wiring.test(await Bun.file(`${root}/${tracker.entrypoint}`).text())
  ) {
    throw new Error(`${tracker.entrypoint} must load ${tracker.path}`);
  }
}

const expectedHostnames = new Set([
  "sjer.red",
  "resume.sjer.red",
  "webring.sjer.red",
  "better-skill-capped.com",
  "scout-for-lol.com",
  "beta.scout-for-lol.com",
  "ts-mc.net",
  "docs.ts-mc.net",
  "ppl.glitter-boys.com",
  "cook.sjer.red",
  "stocks.sjer.red",
  "wiki.sjer.red",
  "public.ts-mc.net",
  "streambot.sjer.red",
]);

const actualHostnames = new Set(registry.sites.map((site) => site.hostname));
if (
  actualHostnames.size !== expectedHostnames.size ||
  [...expectedHostnames].some((hostname) => !actualHostnames.has(hostname))
) {
  throw new Error(
    "Analytics registry must contain exactly the configured product hosts",
  );
}

const keys = new Set<string>();
for (const site of registry.sites) {
  if (keys.has(site.key)) {
    throw new Error(`Duplicate analytics site key: ${site.key}`);
  }
  keys.add(site.key);
  const expectedFriction = site.key !== "streambot";
  if (site.captureFriction !== expectedFriction) {
    throw new Error(
      `captureFriction must be ${String(expectedFriction)} for ${site.hostname}`,
    );
  }
}

const trackerScriptUrl = `${registry.ingestHost}/t.js`;

for (const tracker of staticTrackers) {
  const site = registry.sites.find(
    (candidate) => candidate.hostname === tracker.hostname,
  );
  if (site === undefined) {
    throw new Error(
      `Analytics registry has no site for ${tracker.hostname} (${tracker.path})`,
    );
  }

  const trackerSource = await Bun.file(`${root}/${tracker.path}`).text();
  assertNoRetiredPostHogMarkers(tracker.path, trackerSource);

  if (tracker.entrypoint !== undefined) {
    if (tracker.wiring === undefined) {
      throw new Error(
        `${tracker.path} declares an entrypoint but no wiring pattern to verify it`,
      );
    }
    const entrypointSource = await Bun.file(
      `${root}/${tracker.entrypoint}`,
    ).text();
    assertNoRetiredPostHogMarkers(tracker.entrypoint, entrypointSource);
    if (!tracker.wiring.test(entrypointSource)) {
      throw new Error(
        `${tracker.entrypoint} must wire ${tracker.path} into the ${tracker.hostname} entrypoint`,
      );
    }
  }

  const allowedHosts = [site.hostname, ...(site.aliases ?? [])].join(",");
  let importsRegistryToken =
    trackerSource.includes("config/analytics-sites.json") &&
    trackerSource.includes(".projectToken");
  if (tracker.tokenConfigPath !== undefined) {
    const tokenConfigSource = await Bun.file(
      `${root}/${tracker.tokenConfigPath}`,
    ).text();
    assertNoRetiredPostHogMarkers(tracker.tokenConfigPath, tokenConfigSource);
    const configDefinesRegistryToken =
      tokenConfigSource.includes("config/analytics-sites.json") &&
      tokenConfigSource.includes(".projectToken") &&
      tokenConfigSource.includes("PUBLIC_ANALYTICS_PROJECT_TOKEN");
    if (!configDefinesRegistryToken) {
      throw new Error(
        `${tracker.tokenConfigPath} must load .projectToken from config/analytics-sites.json and define PUBLIC_ANALYTICS_PROJECT_TOKEN`,
      );
    }
    if (
      !trackerSource.includes("import.meta.env.PUBLIC_ANALYTICS_PROJECT_TOKEN")
    ) {
      throw new Error(
        `${tracker.path} must read import.meta.env.PUBLIC_ANALYTICS_PROJECT_TOKEN`,
      );
    }
    importsRegistryToken = true;
  }
  for (const requiredFragment of [
    trackerScriptUrl,
    ...(importsRegistryToken ? [] : [registry.projectToken]),
    registry.ingestHost,
    site.key,
    allowedHosts,
    "data-site",
    "data-token",
    "data-ingest",
    "data-allowed-hosts",
  ]) {
    if (!trackerSource.includes(requiredFragment)) {
      throw new Error(
        `${tracker.path} must configure first-party tracker value ${requiredFragment}`,
      );
    }
  }

  if (
    tracker.requireSpa === true &&
    !trackerSource.includes('data-spa="true"')
  ) {
    throw new Error(`${tracker.path} must set data-spa="true"`);
  }
  if (
    tracker.requirePageKeyAttr === true &&
    !trackerSource.includes('data-page-key-attr="pageKey"')
  ) {
    throw new Error(`${tracker.path} must set data-page-key-attr="pageKey"`);
  }
  for (const check of tracker.extraChecks ?? []) {
    if (!trackerSource.includes(check)) {
      throw new Error(`${tracker.path} must include ${check}`);
    }
  }
}

// Verify landing-pages interactive events use sjAnalytics (not window.posthog).
const stormLandingPath =
  "packages/landing-pages/src/items/the-storm/landing.ts";
const stormLandingSource = await Bun.file(`${root}/${stormLandingPath}`).text();
assertNoRetiredPostHogMarkers(stormLandingPath, stormLandingSource);
const usesSjAnalyticsCapture =
  stormLandingSource.includes("window.sjAnalytics?.capture(") ||
  (stormLandingSource.includes('Reflect.get(globalThis, "sjAnalytics")') &&
    stormLandingSource.includes('Reflect.get(analytics, "capture")'));
if (!usesSjAnalyticsCapture) {
  throw new Error(
    `${stormLandingPath} must emit events via sjAnalytics capture`,
  );
}

// Scout marketing + docs bootstraps.
const requiredScoutBootstrapFragments = [
  'ingestHost !== "https://t.sjer.red"',
  "/trpc/auth.sessionState",
  'ingestHost + "/t.js"',
  "data-site",
  "data-token",
  "data-ingest",
  "data-allowed-hosts",
  "data-friction",
  'unregisterForSession("guild_id")',
] as const;

for (const bootstrapPath of [
  "packages/scout-for-lol/packages/frontend/public/analytics-bootstrap.js",
  "packages/scout-for-lol/packages/docs-site/public/analytics-bootstrap.js",
]) {
  const source = await Bun.file(`${root}/${bootstrapPath}`).text();
  assertNoRetiredPostHogMarkers(bootstrapPath, source);
  for (const fragment of requiredScoutBootstrapFragments) {
    if (!source.includes(fragment)) {
      throw new Error(
        `${bootstrapPath} must configure Scout analytics setting ${fragment}`,
      );
    }
  }
}

const scoutDocsConfigPath =
  "packages/scout-for-lol/packages/docs-site/astro.config.ts";
const scoutDocsConfig = await Bun.file(`${root}/${scoutDocsConfigPath}`).text();
assertNoRetiredPostHogMarkers(scoutDocsConfigPath, scoutDocsConfig);
for (const requiredSetting of [
  'src: "/docs/analytics-bootstrap.js"',
  '"data-analytics-project-token"',
  '"data-analytics-ingest-host"',
  '"data-analytics-site-key"',
  '"data-analytics-site-domain"',
  '"data-analytics-capture-friction"',
]) {
  if (!scoutDocsConfig.includes(requiredSetting)) {
    throw new Error(
      `${scoutDocsConfigPath} must configure Scout docs analytics setting ${requiredSetting}`,
    );
  }
}

// Scout SPA & Backend SDK usage.
const scoutAppAnalyticsPath =
  "packages/scout-for-lol/packages/app/src/lib/analytics.ts";
const scoutAppAnalytics = await Bun.file(
  `${root}/${scoutAppAnalyticsPath}`,
).text();
assertNoRetiredPostHogMarkers(scoutAppAnalyticsPath, scoutAppAnalytics);
for (const requiredSetting of [
  "@shepherdjerred/analytics-client/browser",
  "createAnalyticsBrowserClient",
  "optOutByDefault: true",
  "capturePageview: false",
  "capturePageleave: true",
  "captureWebVitals: true",
  "respectDnt: true",
  "respectGpc: true",
]) {
  if (!scoutAppAnalytics.includes(requiredSetting)) {
    throw new Error(
      `${scoutAppAnalyticsPath} must configure Scout SPA analytics setting ${requiredSetting}`,
    );
  }
}

const scoutBackendAnalyticsPath =
  "packages/scout-for-lol/packages/backend/src/analytics/product-analytics.ts";
const scoutBackendAnalytics = await Bun.file(
  `${root}/${scoutBackendAnalyticsPath}`,
).text();
assertNoRetiredPostHogMarkers(scoutBackendAnalyticsPath, scoutBackendAnalytics);
if (
  !scoutBackendAnalytics.includes("@shepherdjerred/analytics-client/node") ||
  !scoutBackendAnalytics.includes("createAnalyticsNodeClient")
) {
  throw new Error(
    `${scoutBackendAnalyticsPath} must use @shepherdjerred/analytics-client/node`,
  );
}

// Streambot web & backend.
const streambotSitePath =
  "packages/streambot/src/web/shared/analytics-site.json";
const streambotSite = z
  .strictObject({
    projectToken: z.string(),
    ingestHost: z.string(),
    siteKey: z.string(),
    hostname: z.string(),
  })
  .parse(await Bun.file(`${root}/${streambotSitePath}`).json());
const streambotRegistered = registry.sites.find(
  (site) => site.key === streambotSite.siteKey,
);
if (
  streambotRegistered?.hostname !== streambotSite.hostname ||
  streambotSite.projectToken !== registry.projectToken ||
  streambotSite.ingestHost !== registry.ingestHost
) {
  throw new Error(
    `${streambotSitePath} must match the registry's ${streambotSite.siteKey} site, project token and ingest host`,
  );
}

const streambotConfigPath =
  "packages/streambot/src/web/client/telemetry/analytics-config.ts";
const streambotConfig = await Bun.file(`${root}/${streambotConfigPath}`).text();
assertNoRetiredPostHogMarkers(streambotConfigPath, streambotConfig);
for (const requiredSetting of [
  "ingestHost: ANALYTICS_SITE.ingestHost",
  "capturePageview: false",
  "capturePageleave: true",
  "captureWebVitals: true",
  "captureFriction: false",
  "respectDnt: true",
  "respectGpc: true",
  "beforeSend: (result) => sanitizeCapture(result, siteOrigin)",
]) {
  if (!streambotConfig.includes(requiredSetting)) {
    throw new Error(
      `${streambotConfigPath} must configure Streambot analytics setting ${requiredSetting}`,
    );
  }
}

const streambotClientPath =
  "packages/streambot/src/web/client/telemetry/analytics.ts";
const streambotClient = await Bun.file(`${root}/${streambotClientPath}`).text();
assertNoRetiredPostHogMarkers(streambotClientPath, streambotClient);
if (!streambotClient.includes("@shepherdjerred/analytics-client/browser")) {
  throw new Error(
    `${streambotClientPath} must use @shepherdjerred/analytics-client/browser`,
  );
}

const streambotCspPath = "packages/streambot/src/web/server/http/csp.ts";
const streambotCsp = await Bun.file(`${root}/${streambotCspPath}`).text();
assertNoRetiredPostHogMarkers(streambotCspPath, streambotCsp);
if (!streambotCsp.includes("\"script-src 'self'\"")) {
  throw new Error(
    `${streambotCspPath} must keep script-src strictly 'self' (bundled ESM client)`,
  );
}

const streambotBackendPath =
  "packages/streambot/src/observability/product-analytics.ts";
const streambotBackend = await Bun.file(
  `${root}/${streambotBackendPath}`,
).text();
assertNoRetiredPostHogMarkers(streambotBackendPath, streambotBackend);
if (
  !streambotBackend.includes("@shepherdjerred/analytics-client/node") ||
  !streambotBackend.includes("createAnalyticsNodeClient")
) {
  throw new Error(
    `${streambotBackendPath} must use @shepherdjerred/analytics-client/node`,
  );
}

// Ensure retired posthog-js / posthog-node packages are removed from Scout and Streambot manifests.
const PackageManifestSchema = z.looseObject({
  dependencies: z.record(z.string(), z.string()).optional(),
});
for (const manifestPath of [
  "packages/scout-for-lol/packages/app/package.json",
  "packages/scout-for-lol/packages/backend/package.json",
  "packages/streambot/package.json",
]) {
  const manifestText = await Bun.file(`${root}/${manifestPath}`).text();
  assertNoRetiredPostHogMarkers(manifestPath, manifestText);
  const manifest = PackageManifestSchema.parse(JSON.parse(manifestText));
  if (
    manifest.dependencies?.["@shepherdjerred/analytics-client"] === undefined
  ) {
    throw new Error(
      `${manifestPath} must list @shepherdjerred/analytics-client under dependencies`,
    );
  }
}

if (registry.projectToken === "phc_REPLACEWITHEXISTINGPROJECTTOKEN") {
  throw new Error(
    "Replace the project-token placeholder with the public write token",
  );
}

console.log(
  `Validated ${String(staticTrackers.length)} static sites + Scout + Streambot on first-party analytics (${registry.ingestHost})`,
);
