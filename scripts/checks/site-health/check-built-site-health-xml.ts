import path from "node:path";
import { XMLParser } from "fast-xml-parser";
import { SyntaxValidator } from "fast-xml-validator";
import { z } from "zod";
import type { PublicStaticSitePolicy } from "./site-health-policy.ts";

const LocEntrySchema = z.object({
  loc: z.string().min(1),
});

type LocEntry = z.infer<typeof LocEntrySchema>;

const SitemapIndexSchema = z.object({
  sitemapindex: z.object({
    sitemap: z.union([LocEntrySchema, z.array(LocEntrySchema)]),
  }),
});

const UrlSetSchema = z.object({
  urlset: z.object({
    url: z.union([LocEntrySchema, z.array(LocEntrySchema)]),
  }),
});

const xmlParser = new XMLParser({
  ignoreAttributes: true,
  trimValues: true,
});

function toLocArray(value: LocEntry | LocEntry[]): readonly LocEntry[] {
  return Array.isArray(value) ? value : [value];
}

export function validateXmlSyntax(xmlText: string): string | undefined {
  try {
    SyntaxValidator.validate(xmlText);
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

function validateUrlSetXml(
  hostname: string,
  relPath: string,
  xmlText: string,
): string[] {
  const syntaxError = validateXmlSyntax(xmlText);
  if (syntaxError !== undefined) {
    return [`${hostname}: ${relPath} is not valid XML (${syntaxError})`];
  }
  const urlset = UrlSetSchema.safeParse(xmlParser.parse(xmlText));
  if (!urlset.success) {
    return [
      `${hostname}: ${relPath} must contain a <urlset> with at least one <url><loc>`,
    ];
  }
  const canonicalPrefix = `https://${hostname}/`;
  const urls = toLocArray(urlset.data.urlset.url);
  if (urls.length === 0) {
    return [`${hostname}: ${relPath} contains no URLs`];
  }
  const errors: string[] = [];
  for (const entry of urls) {
    if (
      entry.loc !== `https://${hostname}` &&
      !entry.loc.startsWith(canonicalPrefix)
    ) {
      errors.push(
        `${hostname}: ${relPath} contains non-canonical URL ${entry.loc}`,
      );
    }
  }
  return errors;
}

async function validateChildSitemap(
  hostname: string,
  parentRelPath: string,
  distDir: string,
  loc: string,
): Promise<string[]> {
  let childUrl: URL;
  try {
    childUrl = new URL(loc);
  } catch {
    return [
      `${hostname}: dist/${parentRelPath} has invalid child sitemap URL ${loc}`,
    ];
  }
  const canonicalOrigin = `https://${hostname}`;
  if (childUrl.origin !== canonicalOrigin) {
    return [
      `${hostname}: dist/${parentRelPath} child sitemap ${loc} does not match canonical origin ${canonicalOrigin}`,
    ];
  }
  const childRel = childUrl.pathname.slice(1);
  const childFile = Bun.file(path.join(distDir, childRel));
  if (!(await childFile.exists()) || childFile.size === 0) {
    return [
      `${hostname}: child sitemap dist/${childRel} referenced by ${parentRelPath} is missing`,
    ];
  }
  return validateUrlSetXml(hostname, childRel, await childFile.text());
}

export async function validateBuiltSitemap(
  policy: PublicStaticSitePolicy,
  distDir: string,
): Promise<string[]> {
  if (policy.sitemap === null) return [];
  const relPath = policy.sitemap.slice(1);
  const sitemapFile = Bun.file(path.join(distDir, relPath));
  if (!(await sitemapFile.exists()) || sitemapFile.size === 0) {
    return [`${policy.hostname}: missing or empty dist/${relPath}`];
  }
  const xmlText = await sitemapFile.text();
  const syntaxError = validateXmlSyntax(xmlText);
  if (syntaxError !== undefined) {
    return [
      `${policy.hostname}: dist/${relPath} is not valid XML (${syntaxError})`,
    ];
  }

  const indexResult = SitemapIndexSchema.safeParse(xmlParser.parse(xmlText));
  if (!indexResult.success) {
    return validateUrlSetXml(policy.hostname, relPath, xmlText);
  }
  const children = toLocArray(indexResult.data.sitemapindex.sitemap);
  if (children.length === 0) {
    return [`${policy.hostname}: dist/${relPath} <sitemapindex> is empty`];
  }
  const results = await Promise.all(
    children.map((child) =>
      validateChildSitemap(policy.hostname, relPath, distDir, child.loc),
    ),
  );
  return results.flat();
}
