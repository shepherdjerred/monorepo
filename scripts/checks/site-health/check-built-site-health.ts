#!/usr/bin/env bun

import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  validateBuiltSitemap,
  validateXmlSyntax,
} from "./check-built-site-health-xml.ts";
import { parseHtmlHead, type ParsedHtmlHead } from "./parse-html-head.ts";
import {
  SITE_HEALTH_POLICY,
  getSiteHealthPolicy,
  type PublicStaticSitePolicy,
} from "./site-health-policy.ts";

const ManifestSchema = z.object({
  icons: z
    .array(
      z.object({
        src: z.string().min(1),
      }),
    )
    .min(1),
});

const JsonLdNodeSchema = z.object({
  "@type": z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
});

const JsonLdDocumentSchema = z.union([
  z.object({
    "@context": z.union([z.string().min(1), z.record(z.string(), z.unknown())]),
    "@type": z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
  }),
  z.object({
    "@context": z.union([z.string().min(1), z.record(z.string(), z.unknown())]),
    "@graph": z.array(JsonLdNodeSchema).min(1),
  }),
]);

async function fileIsNonEmpty(filePath: string): Promise<boolean> {
  const file = Bun.file(filePath);
  return (await file.exists()) && file.size > 0;
}

function resolveDistRelative(
  distDir: string,
  baseRelFile: string,
  target: string,
): string {
  return target.startsWith("/")
    ? path.join(distDir, target.slice(1))
    : path.resolve(path.dirname(path.join(distDir, baseRelFile)), target);
}

async function validateRobotsSitemapLine(
  hostname: string,
  distDir: string,
  sitemapUrl: string,
  externalPaths: ReadonlySet<string>,
): Promise<string | undefined> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(sitemapUrl);
  } catch {
    return `${hostname}: dist/robots.txt has invalid Sitemap URL: ${sitemapUrl}`;
  }
  const canonicalOrigin = `https://${hostname}`;
  if (
    parsedUrl.origin === canonicalOrigin &&
    !externalPaths.has(parsedUrl.pathname)
  ) {
    const relTarget = parsedUrl.pathname.slice(1);
    if (!(await fileIsNonEmpty(path.join(distDir, relTarget)))) {
      return `${hostname}: dist/robots.txt Sitemap ${sitemapUrl} does not map to a built file (${relTarget})`;
    }
  }
  return undefined;
}

async function validateRobotsTxt(
  policy: PublicStaticSitePolicy,
  distDir: string,
): Promise<string[]> {
  const robotsFile = Bun.file(path.join(distDir, "robots.txt"));
  if (!(await robotsFile.exists()) || robotsFile.size === 0) {
    return [`${policy.hostname}: missing or empty dist/robots.txt`];
  }
  const text = await robotsFile.text();
  const errors: string[] = [];
  if (!/^User-agent:\s*\S+/im.test(text)) {
    errors.push(`${policy.hostname}: dist/robots.txt must declare User-agent:`);
  }

  const externalPaths = new Set(policy.externalSitemapPaths);
  const declaredSitemaps: string[] = [];
  for (const rawLine of text.split(/\r?\n/u)) {
    const match = /^Sitemap:\s*(\S+)\s*$/iu.exec(rawLine.trim());
    const sitemapUrl = match?.[1];
    if (sitemapUrl === undefined) continue;
    declaredSitemaps.push(sitemapUrl);
    const sitemapError = await validateRobotsSitemapLine(
      policy.hostname,
      distDir,
      sitemapUrl,
      externalPaths,
    );
    if (sitemapError !== undefined) errors.push(sitemapError);
  }

  if (policy.sitemap !== null) {
    const expected = `https://${policy.hostname}${policy.sitemap}`;
    if (!declaredSitemaps.includes(expected)) {
      errors.push(
        `${policy.hostname}: dist/robots.txt must declare Sitemap: ${expected}`,
      );
    }
  }
  return errors;
}

function validateJsonLdBlocks(
  hostname: string,
  pageRelPath: string,
  blocks: readonly string[],
): string[] {
  if (blocks.length === 0) {
    return [
      `${hostname}: dist/${pageRelPath} is missing <script type="application/ld+json">`,
    ];
  }
  const errors: string[] = [];
  for (const [index, raw] of blocks.entries()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      errors.push(
        `${hostname}: dist/${pageRelPath} JSON-LD block #${String(index + 1)} is invalid JSON (${String(error)})`,
      );
      continue;
    }
    if (!JsonLdDocumentSchema.safeParse(parsed).success) {
      errors.push(
        `${hostname}: dist/${pageRelPath} JSON-LD block #${String(index + 1)} must include @context and @type (or non-empty @graph with @type)`,
      );
    }
  }
  return errors;
}

async function readPageHead(
  distDir: string,
  relPath: string,
  indexHead: ParsedHtmlHead,
): Promise<ParsedHtmlHead | undefined> {
  if (relPath === "index.html") return indexHead;
  const pageFile = Bun.file(path.join(distDir, relPath));
  return (await pageFile.exists())
    ? parseHtmlHead(await pageFile.text())
    : undefined;
}

function validateCanonicalAndOg(
  policy: PublicStaticSitePolicy,
  head: ParsedHtmlHead,
): string[] {
  const errors: string[] = [];
  const canonicalOrigin = `https://${policy.hostname}`;
  if (
    head.canonical === null ||
    (head.canonical !== canonicalOrigin &&
      !head.canonical.startsWith(`${canonicalOrigin}/`))
  ) {
    errors.push(
      `${policy.hostname}: dist/index.html <link rel="canonical"> must start with ${canonicalOrigin} (got ${head.canonical ?? "none"})`,
    );
  }
  if (head.ogTitle === null || head.ogTitle.length === 0) {
    errors.push(
      `${policy.hostname}: dist/index.html must have non-empty og:title`,
    );
  }
  if (
    policy.ogDescriptionRequired &&
    (head.ogDescription === null || head.ogDescription.length === 0)
  ) {
    errors.push(
      `${policy.hostname}: dist/index.html must have non-empty og:description`,
    );
  }
  return errors;
}

function validateIndexBasics(
  policy: PublicStaticSitePolicy,
  head: ParsedHtmlHead,
): string[] {
  const errors: string[] = [];
  if (head.title.length === 0) {
    errors.push(
      `${policy.hostname}: dist/index.html must have a non-empty <title>`,
    );
  }
  if (
    policy.descriptionRequired &&
    (head.description === null || head.description.length === 0)
  ) {
    errors.push(
      `${policy.hostname}: dist/index.html must have a non-empty <meta name="description">`,
    );
  }
  const robotsLower = head.robots?.toLowerCase() ?? "";
  if (policy.rootNoindex && !robotsLower.includes("noindex")) {
    errors.push(
      `${policy.hostname}: dist/index.html is configured as rootNoindex and must emit noindex`,
    );
  }
  if (!policy.rootNoindex && robotsLower.includes("noindex")) {
    errors.push(
      `${policy.hostname}: dist/index.html has stray noindex in <meta name="robots">`,
    );
  }
  return errors;
}

async function validateIndexAndMetadata(
  policy: PublicStaticSitePolicy,
  distDir: string,
): Promise<string[]> {
  const indexFile = Bun.file(path.join(distDir, "index.html"));
  if (!(await indexFile.exists()) || indexFile.size === 0) {
    return [`${policy.hostname}: missing or empty dist/index.html`];
  }
  const head = parseHtmlHead(await indexFile.text());
  const errors = validateIndexBasics(policy, head);

  if (policy.canonicalOgTwitter) {
    errors.push(...validateCanonicalAndOg(policy, head));
    const twitterPage = policy.twitterCardPage ?? "index.html";
    const twitterHead = await readPageHead(distDir, twitterPage, head);
    if (twitterHead === undefined) {
      errors.push(
        `${policy.hostname}: missing dist/${twitterPage} for twitter:card check`,
      );
    } else if (
      twitterHead.twitterCard === null ||
      twitterHead.twitterCard.length === 0
    ) {
      errors.push(
        `${policy.hostname}: dist/${twitterPage} must have non-empty twitter:card`,
      );
    }
  }

  if (policy.jsonLd) {
    const jsonLdPage = policy.jsonLdPage ?? "index.html";
    const jsonLdHead = await readPageHead(distDir, jsonLdPage, head);
    errors.push(
      ...(jsonLdHead === undefined
        ? [`${policy.hostname}: missing dist/${jsonLdPage} for JSON-LD check`]
        : validateJsonLdBlocks(
            policy.hostname,
            jsonLdPage,
            jsonLdHead.jsonLdBlocks,
          )),
    );
  }

  return errors;
}

async function validateBuiltManifest(
  hostname: string,
  manifestPath: string,
  distDir: string,
): Promise<string[]> {
  const rel = manifestPath.slice(1);
  const manifestFile = Bun.file(path.join(distDir, rel));
  if (!(await manifestFile.exists()) || manifestFile.size === 0) {
    return [`${hostname}: missing or empty dist/${rel}`];
  }
  try {
    const parsed = ManifestSchema.parse(JSON.parse(await manifestFile.text()));
    const errors: string[] = [];
    for (const icon of parsed.icons) {
      const iconPath = resolveDistRelative(distDir, rel, icon.src);
      if (!(await fileIsNonEmpty(iconPath))) {
        errors.push(
          `${hostname}: dist/${rel} references missing or empty icon ${icon.src}`,
        );
      }
    }
    return errors;
  } catch (error) {
    return [
      `${hostname}: dist/${rel} is invalid manifest JSON (${String(error)})`,
    ];
  }
}

async function validateCustom404(
  policy: PublicStaticSitePolicy,
  distDir: string,
): Promise<string[]> {
  if (!policy.custom404) return [];
  const notFoundFile = Bun.file(path.join(distDir, "404.html"));
  if (!(await notFoundFile.exists()) || notFoundFile.size === 0) {
    return [`${policy.hostname}: missing or empty dist/404.html`];
  }
  if (!policy.custom404Noindex) return [];
  const head = parseHtmlHead(await notFoundFile.text());
  return (head.robots?.toLowerCase() ?? "").includes("noindex")
    ? []
    : [
        `${policy.hostname}: dist/404.html must include <meta name="robots" content="noindex">`,
      ];
}

async function validateRssFeed(
  policy: PublicStaticSitePolicy,
  distDir: string,
): Promise<string[]> {
  if (!policy.rss) return [];
  const rssFile = Bun.file(path.join(distDir, "rss.xml"));
  if (!(await rssFile.exists()) || rssFile.size === 0) {
    return [`${policy.hostname}: missing or empty dist/rss.xml`];
  }
  const syntaxError = validateXmlSyntax(await rssFile.text());
  return syntaxError === undefined
    ? []
    : [`${policy.hostname}: dist/rss.xml is not valid XML (${syntaxError})`];
}

async function validateAssetsAndExtras(
  policy: PublicStaticSitePolicy,
  distDir: string,
): Promise<string[]> {
  const requiredFiles: string[] = [];
  if (policy.faviconIco) requiredFiles.push("favicon.ico");
  if (policy.appleTouchIcon !== null) {
    requiredFiles.push(policy.appleTouchIcon.slice(1));
  }
  if (policy.llmsTxt) requiredFiles.push("llms.txt");
  if (policy.llmsFullTxt) requiredFiles.push("llms-full.txt");

  const fileChecks = await Promise.all(
    requiredFiles.map(async (rel) =>
      (await fileIsNonEmpty(path.join(distDir, rel)))
        ? []
        : [`${policy.hostname}: missing or empty dist/${rel}`],
    ),
  );

  const [notFoundErrors, manifestErrors, rssErrors] = await Promise.all([
    validateCustom404(policy, distDir),
    policy.manifest === null
      ? Promise.resolve([])
      : validateBuiltManifest(policy.hostname, policy.manifest, distDir),
    validateRssFeed(policy, distDir),
  ]);

  return [
    ...notFoundErrors,
    ...fileChecks.flat(),
    ...manifestErrors,
    ...rssErrors,
  ];
}

export async function validateBuiltSiteHealth(
  hostname: string,
  distDir: string,
): Promise<string[]> {
  const entry = getSiteHealthPolicy(hostname);
  if (entry === undefined) {
    return [
      `Unknown hostname ${hostname}: not declared in site-health-policy.ts`,
    ];
  }
  if (entry.kind !== "public-static") {
    return [
      `${hostname} has kind "${entry.kind}" and is not a public-static site`,
    ];
  }

  const [robotsErrors, sitemapErrors, indexErrors, assetErrors] =
    await Promise.all([
      entry.robotsTxt ? validateRobotsTxt(entry, distDir) : Promise.resolve([]),
      validateBuiltSitemap(entry, distDir),
      validateIndexAndMetadata(entry, distDir),
      validateAssetsAndExtras(entry, distDir),
    ]);

  return [...robotsErrors, ...sitemapErrors, ...indexErrors, ...assetErrors];
}

export async function assertBuiltSiteHealth(
  hostname: string,
  distDir: string,
): Promise<void> {
  const errors = await validateBuiltSiteHealth(hostname, distDir);
  if (errors.length > 0) {
    throw new Error(
      `Built site health check failed for ${hostname} (${distDir}):\n${errors
        .map((error) => `  - ${error}`)
        .join("\n")}`,
    );
  }
}

async function runByPackageDir(
  pkgDir: string,
  jsonOutput: boolean,
): Promise<void> {
  const normalizedPkgDir = pkgDir.replace(/\/+$/u, "");
  const entry = SITE_HEALTH_POLICY.find(
    (item) =>
      item.kind === "public-static" &&
      item.packageDir === normalizedPkgDir &&
      item.validateDist,
  );
  if (entry?.kind !== "public-static") {
    const out = jsonOutput
      ? JSON.stringify({
          applicable: false,
          hostname: null,
          distDir: null,
          passed: true,
          errors: [],
        })
      : `built-site-health: not applicable for ${normalizedPkgDir} (no validateDist policy)`;
    console.log(out);
    return;
  }

  const root = fileURLToPath(new URL("../../..", import.meta.url));
  const resolvedDist = path.resolve(root, entry.distDir);
  const errors = await validateBuiltSiteHealth(entry.hostname, resolvedDist);
  const passed = errors.length === 0;
  if (jsonOutput) {
    console.log(
      JSON.stringify({
        applicable: true,
        hostname: entry.hostname,
        distDir: entry.distDir,
        passed,
        errors,
      }),
    );
    if (!passed) {
      process.exit(1);
    }
    return;
  }
  if (!passed) {
    await assertBuiltSiteHealth(entry.hostname, resolvedDist);
  }
  console.log(
    `✓ built-site-health: ${entry.hostname} (${resolvedDist}) passed`,
  );
}

async function main(): Promise<void> {
  const args = Bun.argv.slice(2);
  const pkgFlagIdx = args.indexOf("--package-dir");
  if (pkgFlagIdx !== -1) {
    const pkgDir = args[pkgFlagIdx + 1];
    if (pkgDir === undefined || pkgDir.length === 0) {
      console.error(
        "Usage: bun scripts/checks/site-health/check-built-site-health.ts --package-dir <relDir> [--json]",
      );
      process.exit(1);
    }
    await runByPackageDir(pkgDir, args.includes("--json"));
    return;
  }

  const hostname = args[0];
  const distDir = args[1];
  if (hostname === undefined || distDir === undefined) {
    console.error(
      "Usage: bun scripts/checks/site-health/check-built-site-health.ts <hostname> <distDir>",
    );
    process.exit(1);
  }
  await assertBuiltSiteHealth(hostname, path.resolve(distDir));
  console.log(`✓ built-site-health: ${hostname} (${distDir}) passed`);
}

if (import.meta.main) {
  await main();
}
