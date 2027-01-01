export type StaticTrackerSpec = {
  readonly path: string;
  readonly hostname: string;
  readonly tokenConfigPath?: string;
  readonly entrypoint?: string;
  readonly wiring?: RegExp;
  readonly requireSpa?: boolean;
  readonly requirePageKeyAttr?: boolean;
  readonly extraChecks?: readonly string[];
};

export const STATIC_TRACKERS: readonly StaticTrackerSpec[] = [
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
    path: "packages/webring/scripts/analytics.ts",
    entrypoint: "packages/webring/scripts/docs-browser.ts",
    hostname: "webring.sjer.red",
    wiring: /^import\s+["']\.\/analytics\.ts["'];?$/mu,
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
  {
    path: "packages/glitter-boys/astro.config.ts",
    hostname: "glitter-boys.com",
  },
  {
    path: "packages/scout-for-lol/packages/design-system/.storybook/main.ts",
    hostname: "design.scout-for-lol.com",
    requireSpa: true,
  },
  {
    path: "packages/cross-compilers-site/src/layouts/Layout.astro",
    hostname: "cross-compilers.sjer.red",
    tokenConfigPath: "packages/cross-compilers-site/astro.config.mjs",
  },
  {
    path: "packages/arcade/packages/frontend/index.html",
    hostname: "arcade.sjer.red",
    requireSpa: true,
  },
  {
    path: "packages/storm-account/index.html",
    hostname: "account.ts-mc.net",
    requireSpa: true,
  },
  {
    // The redesigned client, served beside the current one.
    path: "packages/storm-account/next.html",
    hostname: "account.ts-mc.net",
    requireSpa: true,
  },
  {
    path: "packages/storm-stats/index.html",
    hostname: "stats.ts-mc.net",
    requireSpa: true,
  },
  {
    // The redesigned client, served beside the current one.
    path: "packages/storm-stats/next.html",
    hostname: "stats.ts-mc.net",
    requireSpa: true,
  },
  {
    path: "packages/storm-livemap/index.html",
    hostname: "livemap.ts-mc.net",
    requireSpa: true,
  },
  {
    path: "packages/feeds/index.html",
    hostname: "feeds.sjer.red",
    requireSpa: true,
  },
  {
    path: "packages/orange/index.html",
    hostname: "orange.sjer.red",
    requireSpa: true,
  },
];

/**
 * Whether the tracker source sets `fragment`. A `data-*` attribute counts in
 * markup (`data-site`) or through the DOM `dataset` property a TypeScript
 * tracker uses (`dataset["site"]`, `dataset.allowedHosts`); any other
 * fragment must appear literally.
 */
function configuresFragment(source: string, fragment: string): boolean {
  if (source.includes(fragment)) return true;
  if (!fragment.startsWith("data-")) return false;
  const property = fragment
    .slice("data-".length)
    .replaceAll(/-([a-z])/gu, (_match, letter: string) => letter.toUpperCase());
  return (
    source.includes(`dataset["${property}"]`) ||
    source.includes(`dataset.${property} `) ||
    source.includes(`dataset.${property}=`)
  );
}

/** Throws naming the first of `fragments` the tracker at `path` does not set. */
export function assertConfigures(
  path: string,
  source: string,
  fragments: readonly string[],
): void {
  const missing = fragments.find(
    (fragment) => !configuresFragment(source, fragment),
  );
  if (missing !== undefined) {
    throw new Error(
      `${path} must configure first-party tracker value ${missing}`,
    );
  }
}
