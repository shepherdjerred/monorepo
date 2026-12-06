import {
  collectRobotsPolicyIssues,
  emptyRobotsAiPolicy,
  evaluateRobotsAiPolicy,
  type RobotsAiPolicy,
} from "./ai-robots.ts";
import {
  extractXmlLocs,
  parseRobotsTxt,
  rewriteUrlOrigin,
  tryOrigin,
  type SeoIssue,
} from "./html.ts";
import {
  MAX_REDIRECTS,
  checkResourceOk,
  resolveCheckUrl,
  runWithConcurrency,
} from "./http.ts";

const MAX_SITEMAP_DEPTH = 4;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export type RobotsFetchResult = {
  found: boolean;
  status: number | null;
  blocksAll: boolean;
  sitemaps: string[];
  aiPolicy: RobotsAiPolicy;
};

export type FetchPageOutcome = {
  status: number | null;
  redirectChain: string[];
  xRobotsTag: string | null;
  html: string | null;
  fetchError: string | null;
};

export async function fetchRobots(params: {
  baseOrigin: string;
  checkAi: boolean;
  fetchImpl: typeof fetch;
  siteIssues: SeoIssue[];
}): Promise<RobotsFetchResult> {
  const robotsUrl = `${params.baseOrigin}/robots.txt`;
  try {
    const res = await params.fetchImpl(robotsUrl, { method: "GET" });
    if (!res.ok) {
      params.siteIssues.push({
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
        aiPolicy: emptyRobotsAiPolicy(),
      };
    }
    const body = await res.text();
    const parsed = parseRobotsTxt(body);
    const aiPolicy = evaluateRobotsAiPolicy(body);
    if (parsed.blocksAll) {
      params.siteIssues.push({
        severity: "error",
        code: "robots-disallow-all",
        message: "robots.txt contains Disallow: / for User-agent: *",
        url: robotsUrl,
      });
    }
    if (params.checkAi) {
      collectRobotsPolicyIssues(aiPolicy, robotsUrl, params.siteIssues);
    }
    return { found: true, status: res.status, ...parsed, aiPolicy };
  } catch (error) {
    params.siteIssues.push({
      severity: "warning",
      code: "robots-fetch-error",
      message: `Failed to fetch robots.txt: ${error instanceof Error ? error.message : String(error)}`,
      url: robotsUrl,
    });
    return {
      found: false,
      status: null,
      blocksAll: false,
      sitemaps: [],
      aiPolicy: emptyRobotsAiPolicy(),
    };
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

export async function collectSitemaps(params: {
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
    if (depth > MAX_SITEMAP_DEPTH) {
      return;
    }
    const fetchUrl = rewriteUrlOrigin(sitemapUrl, params.rewriteOrigin);
    if (visited.has(fetchUrl)) {
      return;
    }
    visited.add(fetchUrl);

    const xml = await fetchSitemapXml(fetchUrl, params.fetchImpl);
    if (xml === null) {
      return;
    }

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
    if (params.initialSitemaps.length === 0 && pageUrls.length > 0) {
      break;
    }
  }

  return { sitemapsChecked, pageUrls, discoveredSiteOrigin };
}

export async function fetchPageWithRedirects(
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

export async function verifyReferencedImages(params: {
  pages: { url: string; issues: SeoIssue[] }[];
  imageLists: readonly (readonly string[])[];
  kind: { invalidCode: string; brokenCode: string; label: string };
  rewriteOrigin: string | null;
  discoveredSiteOrigin: string | null;
  concurrency: number;
  fetchImpl: typeof fetch;
}): Promise<{ checked: number; broken: number }> {
  const unique = new Map<string, { rawUrl: string; pageIndices: number[] }>();

  for (const [index, urls] of params.imageLists.entries()) {
    const page = params.pages[index];
    if (page === undefined) {
      continue;
    }
    for (const rawUrl of urls) {
      if (rawUrl.length === 0) {
        continue;
      }
      let resolved: string;
      try {
        resolved = new URL(rawUrl, page.url).toString();
      } catch {
        page.issues.push({
          severity: "error",
          code: params.kind.invalidCode,
          message: `Invalid ${params.kind.label} URL "${rawUrl}"`,
          url: page.url,
        });
        continue;
      }
      const checkUrl = resolveCheckUrl({
        resolvedUrl: resolved,
        rewriteOrigin: params.rewriteOrigin,
        discoveredSiteOrigin: params.discoveredSiteOrigin,
      });
      const existing = unique.get(checkUrl);
      if (existing === undefined) {
        unique.set(checkUrl, { rawUrl, pageIndices: [index] });
      } else if (!existing.pageIndices.includes(index)) {
        existing.pageIndices.push(index);
      }
    }
  }

  let broken = 0;
  const entries = [...unique.entries()];
  await runWithConcurrency(
    entries,
    params.concurrency,
    async ([checkUrl, meta]) => {
      const check = await checkResourceOk(checkUrl, params.fetchImpl);
      if (check.ok) {
        return;
      }
      broken += 1;
      for (const pageIdx of meta.pageIndices) {
        const page = params.pages[pageIdx];
        page?.issues.push({
          severity: "error",
          code: params.kind.brokenCode,
          message: `${params.kind.label} "${meta.rawUrl}" failed verification (${check.detail})`,
          url: page.url,
        });
      }
    },
  );
  return { checked: entries.length, broken };
}
