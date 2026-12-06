export type SeoIssueSeverity = "error" | "warning";

export type SeoIssue = {
  severity: SeoIssueSeverity;
  code: string;
  message: string;
  url?: string | undefined;
};

export type ParsedPageMetadata = {
  title: string | null;
  description: string | null;
  canonical: string | null;
  ogTitle: string | null;
  ogDescription: string | null;
  ogImage: string | null;
  jsonLdCount: number;
};

const TITLE_MIN_LENGTH = 10;
const TITLE_MAX_LENGTH = 65;
const DESCRIPTION_MAX_LENGTH = 160;

export function decodeEntities(text: string): string {
  return text
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&apos;", "'");
}

export function parseTagAttributes(rawAttrs: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrPattern =
    /([a-zA-Z_:][-\w:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gu;
  for (const match of rawAttrs.matchAll(attrPattern)) {
    const name = match[1]?.toLowerCase();
    if (name === undefined) continue;
    const rawValue = match[2] ?? match[3] ?? match[4] ?? "";
    attrs[name] = decodeEntities(rawValue).trim();
  }
  return attrs;
}

export function parseRobotsTxt(body: string): {
  blocksAll: boolean;
  sitemaps: string[];
} {
  let inWildcardAgent = false;
  let blocksAll = false;
  const sitemaps: string[] = [];

  for (const rawLine of body.split(/\r?\n/u)) {
    const line = rawLine.split("#")[0]?.trim() ?? "";
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const directive = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    if (directive === "user-agent") {
      inWildcardAgent = value === "*";
    } else if (inWildcardAgent && directive === "disallow" && value === "/") {
      blocksAll = true;
    } else if (directive === "sitemap" && value.length > 0) {
      sitemaps.push(value);
    }
  }
  return { blocksAll, sitemaps };
}

export function extractXmlLocs(xml: string): string[] {
  const locs: string[] = [];
  for (const match of xml.matchAll(/<loc\b[^>]*>([\s\S]*?)<\/loc>/giu)) {
    const value = decodeEntities(match[1] ?? "").trim();
    if (value.length > 0) locs.push(value);
  }
  return locs;
}

function parseTitle(
  html: string,
  pageUrl: string,
  issues: SeoIssue[],
): string | null {
  const match = /<title\b[^>]*>([\s\S]*?)<\/title>/iu.exec(html);
  const title =
    match === null
      ? null
      : decodeEntities(match[1] ?? "")
          .replaceAll(/\s+/gu, " ")
          .trim();

  if (title === null || title.length === 0) {
    issues.push({
      severity: "error",
      code: "missing-title",
      message: "Missing or empty <title>",
      url: pageUrl,
    });
  } else if (title.length < TITLE_MIN_LENGTH) {
    issues.push({
      severity: "warning",
      code: "title-too-short",
      message: `<title> is short (${String(title.length)} chars; recommended >= ${String(TITLE_MIN_LENGTH)})`,
      url: pageUrl,
    });
  } else if (title.length > TITLE_MAX_LENGTH) {
    issues.push({
      severity: "warning",
      code: "title-too-long",
      message: `<title> is too long (${String(title.length)} chars; recommended <= ${String(TITLE_MAX_LENGTH)})`,
      url: pageUrl,
    });
  }
  return title;
}

type MetaAccumulator = {
  description: string | null;
  ogTitle: string | null;
  ogDescription: string | null;
  ogImage: string | null;
  hasMetaNoindex: boolean;
};

function applyMetaTag(acc: MetaAccumulator, rawAttrs: string): void {
  const attrs = parseTagAttributes(rawAttrs);
  const name = attrs["name"]?.toLowerCase();
  const prop = attrs["property"]?.toLowerCase();
  const key = prop ?? name;
  const content = attrs["content"] ?? "";

  if (name === "description" && acc.description === null) {
    acc.description = content;
  }
  if (
    (name === "robots" || name === "googlebot") &&
    /\bnoindex\b/iu.test(content)
  ) {
    acc.hasMetaNoindex = true;
  }
  if (key === "og:title" && acc.ogTitle === null) acc.ogTitle = content;
  if (key === "og:description" && acc.ogDescription === null) {
    acc.ogDescription = content;
  }
  if (key === "og:image" && acc.ogImage === null) acc.ogImage = content;
}

function parseMetaTags(
  html: string,
  pageUrl: string,
  issues: SeoIssue[],
): {
  description: string | null;
  ogTitle: string | null;
  ogDescription: string | null;
  ogImage: string | null;
} {
  const acc: MetaAccumulator = {
    description: null,
    ogTitle: null,
    ogDescription: null,
    ogImage: null,
    hasMetaNoindex: false,
  };
  for (const match of html.matchAll(/<meta\b([^>]*)>/giu)) {
    applyMetaTag(acc, match[1] ?? "");
  }
  validateMetaFields(acc, pageUrl, issues);
  return {
    description: acc.description,
    ogTitle: acc.ogTitle,
    ogDescription: acc.ogDescription,
    ogImage: acc.ogImage,
  };
}

function validateMetaFields(
  meta: {
    description: string | null;
    ogTitle: string | null;
    ogDescription: string | null;
    ogImage: string | null;
    hasMetaNoindex: boolean;
  },
  pageUrl: string,
  issues: SeoIssue[],
): void {
  if (meta.hasMetaNoindex) {
    issues.push({
      severity: "error",
      code: "meta-noindex",
      message: 'Accidental noindex directive in <meta name="robots">',
      url: pageUrl,
    });
  }
  if (meta.description === null || meta.description.length === 0) {
    issues.push({
      severity: "warning",
      code: "missing-description",
      message: 'Missing or empty <meta name="description">',
      url: pageUrl,
    });
  } else if (meta.description.length > DESCRIPTION_MAX_LENGTH) {
    issues.push({
      severity: "warning",
      code: "description-too-long",
      message: `<meta name="description"> is too long (${String(meta.description.length)} chars; recommended <= ${String(DESCRIPTION_MAX_LENGTH)})`,
      url: pageUrl,
    });
  }
  if (meta.ogTitle === null || meta.ogTitle.length === 0) {
    issues.push({
      severity: "warning",
      code: "missing-og-title",
      message: "Missing og:title metadata",
      url: pageUrl,
    });
  }
  if (meta.ogDescription === null || meta.ogDescription.length === 0) {
    issues.push({
      severity: "warning",
      code: "missing-og-description",
      message: "Missing og:description metadata",
      url: pageUrl,
    });
  }
  if (meta.ogImage === null || meta.ogImage.length === 0) {
    issues.push({
      severity: "warning",
      code: "missing-og-image",
      message: "Missing og:image metadata",
      url: pageUrl,
    });
  }
}

function parseCanonical(
  html: string,
  pageUrl: string,
  expectedCanonicalOrigin: string,
  issues: SeoIssue[],
): string | null {
  let canonical: string | null = null;
  for (const match of html.matchAll(/<link\b([^>]*)>/giu)) {
    if (canonical !== null) break;
    const attrs = parseTagAttributes(match[1] ?? "");
    const relTokens = (attrs["rel"] ?? "").toLowerCase().split(/\s+/u);
    if (relTokens.includes("canonical")) {
      canonical = attrs["href"] ?? "";
    }
  }

  if (canonical === null || canonical.length === 0) {
    issues.push({
      severity: "warning",
      code: "missing-canonical",
      message: 'Missing <link rel="canonical">',
      url: pageUrl,
    });
    return canonical;
  }

  try {
    const parsedCanonical = new URL(canonical);
    if (parsedCanonical.origin !== expectedCanonicalOrigin) {
      issues.push({
        severity: "warning",
        code: "canonical-cross-origin",
        message: `Canonical URL origin (${parsedCanonical.origin}) does not match expected origin (${expectedCanonicalOrigin})`,
        url: pageUrl,
      });
    }
  } catch {
    issues.push({
      severity: "error",
      code: "invalid-canonical",
      message: `Invalid canonical URL "${canonical}"`,
      url: pageUrl,
    });
  }
  return canonical;
}

function parseJsonLd(
  html: string,
  pageUrl: string,
  issues: SeoIssue[],
): number {
  let jsonLdCount = 0;
  for (const match of html.matchAll(
    /<script\b([^>]*)>([\s\S]*?)<\/script>/giu,
  )) {
    const attrs = parseTagAttributes(match[1] ?? "");
    const scriptType = (attrs["type"] ?? "")
      .toLowerCase()
      .split(";")[0]
      ?.trim();
    if (scriptType !== "application/ld+json") continue;
    jsonLdCount += 1;
    try {
      JSON.parse((match[2] ?? "").trim());
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      issues.push({
        severity: "error",
        code: "invalid-json-ld",
        message: `Invalid JSON-LD script #${String(jsonLdCount)}: ${msg}`,
        url: pageUrl,
      });
    }
  }
  return jsonLdCount;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function isLoopbackOrigin(origin: string): boolean {
  try {
    return LOOPBACK_HOSTS.has(new URL(origin).hostname);
  } catch {
    return false;
  }
}

export function tryOrigin(rawUrl: string): string | null {
  try {
    return new URL(rawUrl).origin;
  } catch {
    return null;
  }
}

export function rewriteUrlOrigin(
  rawUrl: string,
  targetOrigin: string | null,
): string {
  if (targetOrigin === null) return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    return parsed.origin === targetOrigin
      ? parsed.toString()
      : `${targetOrigin}${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return rawUrl;
  }
}

export function parsePageHtml(
  html: string,
  pageUrl: string,
  expectedCanonicalOrigin: string,
  issues: SeoIssue[],
): ParsedPageMetadata {
  const title = parseTitle(html, pageUrl, issues);
  const meta = parseMetaTags(html, pageUrl, issues);
  const canonical = parseCanonical(
    html,
    pageUrl,
    expectedCanonicalOrigin,
    issues,
  );
  const jsonLdCount = parseJsonLd(html, pageUrl, issues);
  return { title, ...meta, canonical, jsonLdCount };
}
