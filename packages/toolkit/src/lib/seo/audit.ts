import {
  extractXmlLocs,
  isLoopbackOrigin,
  parsePageHtml,
  parseRobotsTxt,
  rewriteUrlOrigin,
  tryOrigin,
  type SeoIssue,
} from "./html.ts";

export type PageSeoAudit = {
  url: string;
  status: number | null;
  redirectChain: string[];
  title: string | null;
  description: string | null;
  canonical: string | null;
  ogTitle: string | null;
  ogDescription: string | null;
  ogImage: string | null;
  jsonLdCount: number;
  issues: SeoIssue[];
};

export type SeoAuditOptions = {
  targetUrl: string;
  limit?: number | undefined;
  concurrency?: number | undefined;
  singlePage?: boolean | undefined;
  rewriteSitemapOriginTo?: string | undefined;
  fetchImpl?: typeof fetch | undefined;
};

export type SeoAuditResult = {
  targetUrl: string;
  robots: {
    found: boolean;
    status: number | null;
    blocksAll: boolean;
    sitemaps: string[];
  };
  sitemapsChecked: string[];
  urlsDiscovered: number;
  urlsAudited: number;
  ogImagesChecked: number;
  ogImagesBroken: number;
  siteIssues: SeoIssue[];
  pages: PageSeoAudit[];
  summary: {
    errors: number;
    warnings: number;
  };
};

const EMPTY_PAGE_METADATA = {
  title: null,
  description: null,
  canonical: null,
  ogTitle: null,
  ogDescription: null,
  ogImage: null,
  jsonLdCount: 0,
};

const MAX_REDIRECTS = 5;
const MAX_SITEMAP_DEPTH = 4;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = Array.from<R>({ length: items.length });
  const limit = Math.max(1, Math.min(concurrency, items.length || 1));
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (nextIndex < items.length) {
      const current = nextIndex;
      nextIndex += 1;
      const item = items[current];
      if (item !== undefined) {
        results[current] = await worker(item, current);
      }
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return results;
}

async function fetchRobots(
  baseOrigin: string,
  fetchImpl: typeof fetch,
  siteIssues: SeoIssue[],
): Promise<SeoAuditResult["robots"]> {
  const robotsUrl = `${baseOrigin}/robots.txt`;
  try {
    const res = await fetchImpl(robotsUrl, { method: "GET" });
    if (!res.ok) {
      siteIssues.push({
        severity: "warning",
        code: "robots-missing",
        message: `robots.txt returned HTTP ${String(res.status)}`,
        url: robotsUrl,
      });
      return {
        found: false,
        status: res.status,
        blocksAll: false,
        sitemaps: [],
      };
    }
    const parsed = parseRobotsTxt(await res.text());
    if (parsed.blocksAll) {
      siteIssues.push({
        severity: "error",
        code: "robots-disallow-all",
        message: "robots.txt contains Disallow: / for User-agent: *",
        url: robotsUrl,
      });
    }
    return { found: true, status: res.status, ...parsed };
  } catch (error) {
    siteIssues.push({
      severity: "warning",
      code: "robots-fetch-error",
      message: `Failed to fetch robots.txt: ${error instanceof Error ? error.message : String(error)}`,
      url: robotsUrl,
    });
    return { found: false, status: null, blocksAll: false, sitemaps: [] };
  }
}

async function fetchSitemapXml(
  url: string,
  fetchImpl: typeof fetch,
): Promise<string | null> {
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { Accept: "application/xml,text/xml,*/*" },
    });
    return response.ok ? await response.text() : null;
  } catch {
    return null;
  }
}

async function collectSitemaps(params: {
  initialSitemaps: readonly string[];
  baseOrigin: string;
  rewriteOrigin: string | null;
  fetchImpl: typeof fetch;
}): Promise<{
  sitemapsChecked: string[];
  pageUrls: string[];
  discoveredSiteOrigin: string | null;
}> {
  const visited = new Set<string>();
  const sitemapsChecked: string[] = [];
  const pageUrls: string[] = [];
  const seenPages = new Set<string>();
  let discoveredSiteOrigin: string | null = null;

  async function visit(sitemapUrl: string, depth: number): Promise<void> {
    if (depth > MAX_SITEMAP_DEPTH) return;
    const fetchUrl = rewriteUrlOrigin(sitemapUrl, params.rewriteOrigin);
    if (visited.has(fetchUrl)) return;
    visited.add(fetchUrl);

    const xml = await fetchSitemapXml(fetchUrl, params.fetchImpl);
    if (xml === null) return;

    sitemapsChecked.push(fetchUrl);
    const locs = extractXmlLocs(xml);
    for (const loc of locs) {
      discoveredSiteOrigin ??= tryOrigin(loc);
    }

    if (/<sitemapindex\b/iu.test(xml)) {
      for (const child of locs) {
        await visit(child, depth + 1);
      }
      return;
    }

    for (const loc of locs) {
      const resolved = rewriteUrlOrigin(loc, params.rewriteOrigin);
      if (!seenPages.has(resolved)) {
        seenPages.add(resolved);
        pageUrls.push(resolved);
      }
    }
  }

  const seeds =
    params.initialSitemaps.length > 0
      ? params.initialSitemaps
      : [
          `${params.baseOrigin}/sitemap-index.xml`,
          `${params.baseOrigin}/sitemap.xml`,
        ];

  for (const seed of seeds) {
    await visit(seed, 0);
    if (params.initialSitemaps.length === 0 && pageUrls.length > 0) break;
  }

  return { sitemapsChecked, pageUrls, discoveredSiteOrigin };
}

type FetchPageOutcome = {
  status: number | null;
  redirectChain: string[];
  xRobotsTag: string | null;
  html: string | null;
  fetchError: string | null;
};

async function fetchPageWithRedirects(
  url: string,
  fetchImpl: typeof fetch,
): Promise<FetchPageOutcome> {
  const redirectChain: string[] = [];
  let currentUrl = url;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    let response: Response;
    try {
      response = await fetchImpl(currentUrl, {
        method: "GET",
        redirect: "manual",
        headers: { Accept: "text/html,application/xhtml+xml,*/*" },
      });
    } catch (error) {
      return {
        status: null,
        redirectChain,
        xRobotsTag: null,
        html: null,
        fetchError: error instanceof Error ? error.message : String(error),
      };
    }

    const location = response.headers.get("location");
    const hasLocation = location !== null && location.length > 0;
    if (
      hasLocation &&
      hop < MAX_REDIRECTS &&
      REDIRECT_STATUSES.has(response.status)
    ) {
      const nextUrl = new URL(location, currentUrl).toString();
      redirectChain.push(`${String(response.status)} -> ${nextUrl}`);
      currentUrl = nextUrl;
      continue;
    }

    if (response.redirected && redirectChain.length === 0 && response.url) {
      redirectChain.push(`redirect -> ${response.url}`);
    }

    return {
      status: response.status,
      redirectChain,
      xRobotsTag: response.headers.get("x-robots-tag"),
      html: response.status === 200 ? await response.text() : null,
      fetchError: null,
    };
  }

  return {
    status: null,
    redirectChain,
    xRobotsTag: null,
    html: null,
    fetchError: `Exceeded maximum redirects (${String(MAX_REDIRECTS)})`,
  };
}

async function auditSinglePage(
  pageUrl: string,
  expectedCanonicalOrigin: string,
  fetchImpl: typeof fetch,
): Promise<PageSeoAudit> {
  const issues: SeoIssue[] = [];
  const fetched = await fetchPageWithRedirects(pageUrl, fetchImpl);

  if (fetched.redirectChain.length > 0) {
    issues.push({
      severity: "warning",
      code: "redirect-chain",
      message: `Redirect chain: ${fetched.redirectChain.join(" ; ")}`,
      url: pageUrl,
    });
  }

  if (fetched.xRobotsTag !== null && /\bnoindex\b/iu.test(fetched.xRobotsTag)) {
    issues.push({
      severity: "error",
      code: "header-noindex",
      message: `Accidental noindex in X-Robots-Tag header (${fetched.xRobotsTag})`,
      url: pageUrl,
    });
  }

  if (fetched.fetchError !== null || fetched.status !== 200) {
    issues.push({
      severity: "error",
      code: "http-status",
      message:
        fetched.fetchError === null
          ? `Page returned HTTP ${String(fetched.status)}`
          : `Request failed: ${fetched.fetchError}`,
      url: pageUrl,
    });
    return {
      url: pageUrl,
      status: fetched.status,
      redirectChain: fetched.redirectChain,
      ...EMPTY_PAGE_METADATA,
      issues,
    };
  }

  return {
    url: pageUrl,
    status: fetched.status,
    redirectChain: fetched.redirectChain,
    ...parsePageHtml(
      fetched.html ?? "",
      pageUrl,
      expectedCanonicalOrigin,
      issues,
    ),
    issues,
  };
}

async function checkImageUrl(
  url: string,
  fetchImpl: typeof fetch,
): Promise<{ ok: boolean; detail: string }> {
  try {
    let response = await fetchImpl(url, { method: "HEAD" });
    if (response.status === 405 || response.status === 501) {
      response = await fetchImpl(url, { method: "GET" });
    }
    return response.status === 200
      ? { ok: true, detail: "HTTP 200" }
      : { ok: false, detail: `HTTP ${String(response.status)}` };
  } catch (error) {
    return {
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

async function verifyUniqueOgImages(params: {
  pages: PageSeoAudit[];
  rewriteOrigin: string | null;
  discoveredSiteOrigin: string | null;
  concurrency: number;
  fetchImpl: typeof fetch;
}): Promise<{ checked: number; broken: number }> {
  const unique = new Map<string, { rawUrl: string; pageIndices: number[] }>();

  for (const [index, page] of params.pages.entries()) {
    if (page.ogImage === null || page.ogImage.length === 0) continue;
    let resolved: string;
    try {
      resolved = new URL(page.ogImage, page.url).toString();
    } catch {
      page.issues.push({
        severity: "error",
        code: "invalid-og-image",
        message: `Invalid og:image URL "${page.ogImage}"`,
        url: page.url,
      });
      continue;
    }
    const shouldRewrite =
      params.rewriteOrigin !== null &&
      params.discoveredSiteOrigin !== null &&
      resolved.startsWith(params.discoveredSiteOrigin);
    const checkUrl = shouldRewrite
      ? rewriteUrlOrigin(resolved, params.rewriteOrigin)
      : resolved;
    const existing = unique.get(checkUrl);
    if (existing === undefined) {
      unique.set(checkUrl, { rawUrl: page.ogImage, pageIndices: [index] });
    } else {
      existing.pageIndices.push(index);
    }
  }

  let broken = 0;
  const entries = [...unique.entries()];
  await runWithConcurrency(
    entries,
    params.concurrency,
    async ([checkUrl, meta]) => {
      const check = await checkImageUrl(checkUrl, params.fetchImpl);
      if (check.ok) return;
      broken += 1;
      for (const pageIdx of meta.pageIndices) {
        const page = params.pages[pageIdx];
        page?.issues.push({
          severity: "error",
          code: "broken-og-image",
          message: `og:image "${meta.rawUrl}" failed verification (${check.detail})`,
          url: page.url,
        });
      }
    },
  );
  return { checked: entries.length, broken };
}

function tallyIssues(
  siteIssues: readonly SeoIssue[],
  pages: readonly PageSeoAudit[],
): { errors: number; warnings: number } {
  let errors = 0;
  let warnings = 0;
  const allIssues = [...siteIssues, ...pages.flatMap((page) => page.issues)];
  for (const issue of allIssues) {
    if (issue.severity === "error") errors += 1;
    else warnings += 1;
  }
  return { errors, warnings };
}

export async function auditSite(
  options: SeoAuditOptions,
): Promise<SeoAuditResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const limit = options.limit ?? 100;
  const concurrency = options.concurrency ?? 8;
  const parsedTarget = new URL(options.targetUrl);
  const baseOrigin = parsedTarget.origin;
  const rewriteOrigin =
    options.rewriteSitemapOriginTo === undefined
      ? isLoopbackOrigin(baseOrigin)
        ? baseOrigin
        : null
      : new URL(options.rewriteSitemapOriginTo).origin;

  const siteIssues: SeoIssue[] = [];
  const robots = await fetchRobots(baseOrigin, fetchImpl, siteIssues);

  const sitemapData =
    options.singlePage === true
      ? { sitemapsChecked: [], pageUrls: [], discoveredSiteOrigin: null }
      : await collectSitemaps({
          initialSitemaps: robots.sitemaps,
          baseOrigin,
          rewriteOrigin,
          fetchImpl,
        });

  const urlsToAudit =
    sitemapData.pageUrls.length > 0
      ? sitemapData.pageUrls.slice(0, limit)
      : [parsedTarget.toString()];

  const expectedCanonicalOrigin =
    rewriteOrigin === null || sitemapData.discoveredSiteOrigin === null
      ? baseOrigin
      : sitemapData.discoveredSiteOrigin;

  const pages = await runWithConcurrency(urlsToAudit, concurrency, (pageUrl) =>
    auditSinglePage(pageUrl, expectedCanonicalOrigin, fetchImpl),
  );

  const ogSummary = await verifyUniqueOgImages({
    pages,
    rewriteOrigin,
    discoveredSiteOrigin: sitemapData.discoveredSiteOrigin,
    concurrency,
    fetchImpl,
  });

  return {
    targetUrl: parsedTarget.toString(),
    robots,
    sitemapsChecked: sitemapData.sitemapsChecked,
    urlsDiscovered: sitemapData.pageUrls.length,
    urlsAudited: pages.length,
    ogImagesChecked: ogSummary.checked,
    ogImagesBroken: ogSummary.broken,
    siteIssues,
    pages,
    summary: tallyIssues(siteIssues, pages),
  };
}
