import path from "node:path";
import { z } from "zod";
import { parseHtmlHead } from "./parse-html-head.ts";
import type {
  PublicStaticSitePolicy,
  SiteHealthPolicyEntry,
} from "./site-health-policy.ts";

const ManifestSchema = z.object({
  icons: z
    .array(
      z.object({
        src: z.string().min(1),
      }),
    )
    .optional(),
});

const CANONICAL_OG_TWITTER_PATTERNS = [
  ['rel="canonical"', /rel=["']canonical["']/u],
  ["og:title", /property=["']og:title["']/u],
  ["og:description", /property=["']og:description["']/u],
  ["twitter:card", /name=["']twitter:card["']/u],
] as const;

async function readTextIfExists(filePath: string): Promise<string | undefined> {
  const file = Bun.file(filePath);
  return (await file.exists()) ? file.text() : undefined;
}

async function fileNonEmpty(filePath: string): Promise<boolean> {
  const file = Bun.file(filePath);
  return (await file.exists()) && file.size > 0;
}

function resolvePublicAssetPath(
  publicRoot: string,
  manifestRelPath: string,
  iconSrc: string,
): string {
  return iconSrc.startsWith("/")
    ? path.join(publicRoot, iconSrc.slice(1))
    : path.resolve(
        path.dirname(path.join(publicRoot, manifestRelPath)),
        iconSrc,
      );
}

async function checkStormForumDynamic(
  repoRoot: string,
  entry: Extract<SiteHealthPolicyEntry, { kind: "public-dynamic" }>,
): Promise<string[]> {
  const errors: string[] = [];
  const nginxPath = path.join(repoRoot, entry.packageDir, "runtime/nginx.conf");
  const nginx = await readTextIfExists(nginxPath);
  if (nginx === undefined) {
    return [`dynamic: missing ${entry.packageDir}/runtime/nginx.conf`];
  }
  const robotsMatch = /location\s*=\s*\/robots\.txt\s*\{([\s\S]*?)\}/u.exec(
    nginx,
  );
  if (robotsMatch === null) {
    errors.push(
      "dynamic(ts-mc.net): nginx.conf must declare location = /robots.txt",
    );
  } else if (
    entry.sitemap !== null &&
    !(robotsMatch[1] ?? "").includes(
      `Sitemap: https://${entry.hostname}${entry.sitemap}`,
    )
  ) {
    errors.push(
      `dynamic(ts-mc.net): nginx.conf /robots.txt must reference Sitemap: https://${entry.hostname}${entry.sitemap}`,
    );
  }

  if (entry.changePasswordWellKnown) {
    const changePwIndex = nginx.indexOf(
      "location = /.well-known/change-password",
    );
    const dotDenyIndex = nginx.indexOf(String.raw`location ~ /\.`);
    if (changePwIndex === -1) {
      errors.push(
        "dynamic(ts-mc.net): nginx.conf must declare location = /.well-known/change-password",
      );
    } else if (dotDenyIndex !== -1 && changePwIndex > dotDenyIndex) {
      errors.push(
        String.raw`dynamic(ts-mc.net): location = /.well-known/change-password must appear before location ~ /\.`,
      );
    }
  }

  if (entry.cspRequired && !nginx.includes("Content-Security-Policy")) {
    errors.push(
      "dynamic(ts-mc.net): nginx.conf must declare Content-Security-Policy",
    );
  }
  return errors;
}

async function checkStormStatsDynamic(
  repoRoot: string,
  entry: Extract<SiteHealthPolicyEntry, { kind: "public-dynamic" }>,
): Promise<string[]> {
  const errors: string[] = [];
  const pkgDir = path.join(repoRoot, entry.packageDir);
  for (const relPath of [
    "public/robots.txt",
    "public/favicon.ico",
    "public/site.webmanifest",
  ]) {
    if (!(await fileNonEmpty(path.join(pkgDir, relPath)))) {
      errors.push(
        `dynamic(stats.ts-mc.net): missing or empty ${entry.packageDir}/${relPath}`,
      );
    }
  }
  const indexHtml = await readTextIfExists(path.join(pkgDir, "index.html"));
  if (indexHtml === undefined) {
    errors.push(
      `dynamic(stats.ts-mc.net): missing ${entry.packageDir}/index.html`,
    );
  } else {
    for (const [label, pattern] of CANONICAL_OG_TWITTER_PATTERNS) {
      if (!pattern.test(indexHtml)) {
        errors.push(
          `dynamic(stats.ts-mc.net): index.html must contain ${label}`,
        );
      }
    }
  }
  if (entry.cspRequired) {
    const staticServer = await readTextIfExists(
      path.join(pkgDir, "src/server/static.ts"),
    );
    if (!(staticServer?.includes("contentSecurityPolicy") ?? false)) {
      errors.push(
        "dynamic(stats.ts-mc.net): src/server/static.ts must configure contentSecurityPolicy",
      );
    }
  }
  return errors;
}

async function checkHiddenDynamicEntry(
  repoRoot: string,
  entry: Extract<SiteHealthPolicyEntry, { kind: "hidden-dynamic" }>,
): Promise<string[]> {
  const html = await readTextIfExists(
    path.join(repoRoot, entry.htmlEntrypoint),
  );
  if (html === undefined) {
    return [
      `dynamic(${entry.hostname}): missing hidden-dynamic entrypoint ${entry.htmlEntrypoint}`,
    ];
  }
  const head = parseHtmlHead(html);
  const content = head.robots?.toLowerCase() ?? "";
  return content.includes("noindex")
    ? []
    : [
        `dynamic(${entry.hostname}): ${entry.htmlEntrypoint} must declare <meta name="robots" content="noindex, ...">`,
      ];
}

export async function checkDynamicServiceInvariants(
  repoRoot: string,
  policy: readonly SiteHealthPolicyEntry[],
): Promise<string[]> {
  const tasks: Promise<string[]>[] = [];
  for (const entry of policy) {
    if (entry.kind === "public-dynamic" && entry.hostname === "ts-mc.net") {
      tasks.push(checkStormForumDynamic(repoRoot, entry));
    } else if (
      entry.kind === "public-dynamic" &&
      entry.hostname === "stats.ts-mc.net"
    ) {
      tasks.push(checkStormStatsDynamic(repoRoot, entry));
    } else if (entry.kind === "hidden-dynamic") {
      tasks.push(checkHiddenDynamicEntry(repoRoot, entry));
    }
  }
  const results = await Promise.all(tasks);
  return results.flat();
}

async function checkStaticRobotsTxt(
  entry: PublicStaticSitePolicy,
  publicRoot: string | null,
  publicDirLabel: string,
): Promise<string[]> {
  if (!entry.robotsTxt) return [];
  if (publicRoot === null) {
    return [
      `static(${entry.hostname}): robotsTxt is required but publicDir is null`,
    ];
  }
  const robotsText = await readTextIfExists(
    path.join(publicRoot, "robots.txt"),
  );
  if (robotsText === undefined) {
    return [
      `static(${entry.hostname}): missing ${entry.packageDir}/${publicDirLabel}/robots.txt`,
    ];
  }
  const errors: string[] = [];
  if (!/^User-agent:/im.test(robotsText)) {
    errors.push(
      `static(${entry.hostname}): robots.txt must declare User-agent:`,
    );
  }
  if (entry.sitemap !== null) {
    const expected = `Sitemap: https://${entry.hostname}${entry.sitemap}`;
    if (!robotsText.includes(expected)) {
      errors.push(
        `static(${entry.hostname}): robots.txt must include ${expected}`,
      );
    }
  }
  return errors;
}

async function checkStaticManifest(
  entry: PublicStaticSitePolicy,
  publicRoot: string,
  publicDirLabel: string,
): Promise<string[]> {
  if (entry.manifest === null) return [];
  const rel = entry.manifest.slice(1);
  const manifestText = await readTextIfExists(path.join(publicRoot, rel));
  if (manifestText === undefined) {
    return [
      `static(${entry.hostname}): missing ${entry.packageDir}/${publicDirLabel}/${rel}`,
    ];
  }
  try {
    const parsed = ManifestSchema.parse(JSON.parse(manifestText));
    const errors: string[] = [];
    for (const icon of parsed.icons ?? []) {
      const iconPath = resolvePublicAssetPath(publicRoot, rel, icon.src);
      if (!(await fileNonEmpty(iconPath))) {
        errors.push(
          `static(${entry.hostname}): manifest icon ${icon.src} is missing or empty`,
        );
      }
    }
    return errors;
  } catch (error) {
    return [
      `static(${entry.hostname}): invalid manifest JSON (${String(error)})`,
    ];
  }
}

async function checkStaticRobotsAndIcons(
  entry: PublicStaticSitePolicy,
  publicRoot: string | null,
  publicDirLabel: string,
): Promise<string[]> {
  const errors = await checkStaticRobotsTxt(entry, publicRoot, publicDirLabel);
  if (publicRoot === null) return errors;

  if (
    entry.faviconIco &&
    !(await fileNonEmpty(path.join(publicRoot, "favicon.ico")))
  ) {
    errors.push(
      `static(${entry.hostname}): missing or empty ${entry.packageDir}/${publicDirLabel}/favicon.ico`,
    );
  }
  if (entry.appleTouchIcon !== null) {
    const rel = entry.appleTouchIcon.slice(1);
    if (!(await fileNonEmpty(path.join(publicRoot, rel)))) {
      errors.push(
        `static(${entry.hostname}): missing or empty ${entry.packageDir}/${publicDirLabel}/${rel}`,
      );
    }
  }
  errors.push(
    ...(await checkStaticManifest(entry, publicRoot, publicDirLabel)),
  );
  return errors;
}

async function checkStaticAstroSitemap(
  entry: PublicStaticSitePolicy,
  pkgRoot: string,
): Promise<string[]> {
  if (entry.sitemap === null) return [];
  if (entry.astroConfig === null) {
    return [
      `static(${entry.hostname}): sitemap requires astroConfig in policy`,
    ];
  }
  const astroText = await readTextIfExists(
    path.join(pkgRoot, entry.astroConfig),
  );
  if (astroText === undefined) {
    return [
      `static(${entry.hostname}): missing ${entry.packageDir}/${entry.astroConfig}`,
    ];
  }
  const errors: string[] = [];
  const expectedOrigin = `https://${entry.hostname}`;
  if (!astroText.includes(expectedOrigin) || !/\bsite\s*:/u.test(astroText)) {
    errors.push(
      `static(${entry.hostname}): ${entry.astroConfig} must configure site: "${expectedOrigin}"`,
    );
  }
  if (!astroText.includes("@astrojs/sitemap")) {
    errors.push(
      `static(${entry.hostname}): ${entry.astroConfig} must enable @astrojs/sitemap`,
    );
  }
  return errors;
}

async function checkStatic404Source(
  entry: PublicStaticSitePolicy,
  pkgRoot: string,
  publicRoot: string | null,
): Promise<string[]> {
  if (!entry.custom404 || entry.starlight) return [];
  const html404 =
    publicRoot === null
      ? undefined
      : await readTextIfExists(path.join(publicRoot, "404.html"));
  const notFoundSource =
    html404 ??
    (await readTextIfExists(path.join(pkgRoot, "src/pages/404.astro")));
  if (notFoundSource === undefined) {
    return [
      `static(${entry.hostname}): expected 404.html in publicDir or src/pages/404.astro`,
    ];
  }
  return entry.custom404Noindex && !/noindex/iu.test(notFoundSource)
    ? [`static(${entry.hostname}): custom 404 page must include noindex`]
    : [];
}

async function checkStaticDiscoveryEndpoints(
  entry: PublicStaticSitePolicy,
  pkgRoot: string,
  publicRoot: string | null,
): Promise<string[]> {
  const errors = await checkStaticAstroSitemap(entry, pkgRoot);

  for (const [enabled, name] of [
    [entry.llmsTxt, "llms.txt"],
    [entry.llmsFullTxt, "llms-full.txt"],
  ] as const) {
    if (!enabled) continue;
    const hasStatic =
      publicRoot !== null && (await fileNonEmpty(path.join(publicRoot, name)));
    const hasDynamic = await fileNonEmpty(
      path.join(pkgRoot, `src/pages/${name}.ts`),
    );
    if (!hasStatic && !hasDynamic) {
      errors.push(
        `static(${entry.hostname}): expected ${name} in publicDir or src/pages/${name}.ts`,
      );
    }
  }

  if (
    entry.rss &&
    !(await fileNonEmpty(path.join(pkgRoot, "src/pages/rss.xml.ts")))
  ) {
    errors.push(`static(${entry.hostname}): expected src/pages/rss.xml.ts`);
  }

  errors.push(...(await checkStatic404Source(entry, pkgRoot, publicRoot)));
  return errors;
}

function checkCanonicalOgSource(
  entry: PublicStaticSitePolicy,
  entrypoint: string,
  source: string,
): string[] {
  if (entry.starlight && entrypoint === entry.astroConfig) {
    return source.includes("@astrojs/starlight")
      ? []
      : [
          `static(${entry.hostname}): Starlight config must import @astrojs/starlight`,
        ];
  }
  if (entry.astroSeo) {
    return source.includes("<SEO") &&
      source.includes("openGraph") &&
      source.includes("twitter")
      ? []
      : [
          `static(${entry.hostname}): ${entrypoint} must configure <SEO> with openGraph and twitter`,
        ];
  }
  const errors: string[] = [];
  for (const [label, pattern] of CANONICAL_OG_TWITTER_PATTERNS) {
    if (!pattern.test(source)) {
      errors.push(
        `static(${entry.hostname}): ${entrypoint} must contain ${label}`,
      );
    }
  }
  return errors;
}

async function checkStaticEntrypointMetadata(
  entry: PublicStaticSitePolicy,
  pkgRoot: string,
): Promise<string[]> {
  const errors: string[] = [];
  if (entry.canonicalOgTwitter) {
    if (entry.entrypoint === null) {
      errors.push(
        `static(${entry.hostname}): canonicalOgTwitter requires entrypoint in policy`,
      );
    } else {
      const source = await readTextIfExists(
        path.join(pkgRoot, entry.entrypoint),
      );
      errors.push(
        ...(source === undefined
          ? [
              `static(${entry.hostname}): missing entrypoint ${entry.packageDir}/${entry.entrypoint}`,
            ]
          : checkCanonicalOgSource(entry, entry.entrypoint, source)),
      );
    }
  }

  if (entry.jsonLd && entry.entrypoint !== null) {
    const source = await readTextIfExists(path.join(pkgRoot, entry.entrypoint));
    if (!(source?.includes("application/ld+json") ?? false)) {
      errors.push(
        `static(${entry.hostname}): ${entry.entrypoint} must emit application/ld+json`,
      );
    }
  }
  return errors;
}

async function checkPublicStaticSiteSource(
  repoRoot: string,
  entry: PublicStaticSitePolicy,
): Promise<string[]> {
  if (entry.aliasOf !== undefined) return [];
  const pkgRoot = path.join(repoRoot, entry.packageDir);
  const publicRoot =
    entry.publicDir === null ? null : path.join(pkgRoot, entry.publicDir);
  const publicDirLabel = entry.publicDir ?? "";
  const [robotsAndIcons, discovery, metadata] = await Promise.all([
    checkStaticRobotsAndIcons(entry, publicRoot, publicDirLabel),
    checkStaticDiscoveryEndpoints(entry, pkgRoot, publicRoot),
    checkStaticEntrypointMetadata(entry, pkgRoot),
  ]);
  return [...robotsAndIcons, ...discovery, ...metadata];
}

export async function checkStaticSiteSourceInvariants(
  repoRoot: string,
  policy: readonly SiteHealthPolicyEntry[],
): Promise<string[]> {
  const checks: Promise<string[]>[] = [];
  for (const entry of policy) {
    if (entry.kind === "public-static") {
      checks.push(checkPublicStaticSiteSource(repoRoot, entry));
    }
  }
  const results = await Promise.all(checks);
  return results.flat();
}
