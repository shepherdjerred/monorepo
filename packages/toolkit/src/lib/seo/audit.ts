import {
  collectSitemaps,
  fetchPageWithRedirects,
  fetchRobots,
  verifyReferencedImages,
  type RobotsFetchResult,
} from "./crawl.ts";
import { isLoopbackOrigin, parsePageHtml, type SeoIssue } from "./html.ts";
import { runWithConcurrency } from "./http.ts";
import { parseAndValidateJsonLd } from "./jsonld.ts";
import { extractInternalLinks, verifyInternalLinks } from "./links.ts";
import { auditLlmsTxt, emptyLlmsAudit, type LlmsTxtAudit } from "./llms.ts";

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
  jsonLdTypes: string[];
  issues: SeoIssue[];
};

export type SeoAuditOptions = {
  targetUrl: string;
  limit?: number | undefined;
  concurrency?: number | undefined;
  singlePage?: boolean | undefined;
  rewriteSitemapOriginTo?: string | undefined;
  checkLinks?: boolean | undefined;
  maxLinks?: number | undefined;
  checkAi?: boolean | undefined;
  fetchImpl?: typeof fetch | undefined;
};

export type SeoAuditResult = {
  targetUrl: string;
  robots: RobotsFetchResult;
  llms: LlmsTxtAudit;
  sitemapsChecked: string[];
  urlsDiscovered: number;
  urlsAudited: number;
  ogImagesChecked: number;
  ogImagesBroken: number;
  jsonLdImagesChecked: number;
  jsonLdImagesBroken: number;
  internalLinksChecked: number;
  internalLinksBroken: number;
  internalLinkRedirectChains: number;
  siteIssues: SeoIssue[];
  pages: PageSeoAudit[];
  summary: {
    errors: number;
    warnings: number;
  };
};

const EMPTY_PAGE_METADATA: Omit<
  PageSeoAudit,
  "url" | "status" | "redirectChain" | "issues"
> = {
  title: null,
  description: null,
  canonical: null,
  ogTitle: null,
  ogDescription: null,
  ogImage: null,
  jsonLdCount: 0,
  jsonLdTypes: [],
};

const DEFAULT_MAX_LINKS = 50;

type InternalPageAudit = {
  page: PageSeoAudit;
  jsonLdImageUrls: string[];
  internalLinks: string[];
};

async function auditSinglePage(params: {
  pageUrl: string;
  expectedCanonicalOrigin: string;
  rewriteOrigin: string | null;
  checkLinks: boolean;
  fetchImpl: typeof fetch;
}): Promise<InternalPageAudit> {
  const issues: SeoIssue[] = [];
  const fetched = await fetchPageWithRedirects(
    params.pageUrl,
    params.fetchImpl,
  );

  if (fetched.redirectChain.length > 0) {
    issues.push({
      severity: "warning",
      code: "redirect-chain",
      message: `Redirect chain: ${fetched.redirectChain.join(" ; ")}`,
      url: params.pageUrl,
    });
  }

  if (fetched.xRobotsTag !== null && /\bnoindex\b/iu.test(fetched.xRobotsTag)) {
    issues.push({
      severity: "error",
      code: "header-noindex",
      message: `Accidental noindex in X-Robots-Tag header (${fetched.xRobotsTag})`,
      url: params.pageUrl,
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
      url: params.pageUrl,
    });
    return {
      page: {
        url: params.pageUrl,
        status: fetched.status,
        redirectChain: fetched.redirectChain,
        ...EMPTY_PAGE_METADATA,
        issues,
      },
      jsonLdImageUrls: [],
      internalLinks: [],
    };
  }

  const html = fetched.html ?? "";
  const parsed = parsePageHtml(
    html,
    params.pageUrl,
    params.expectedCanonicalOrigin,
    issues,
  );
  const jsonLd = parseAndValidateJsonLd(html, params.pageUrl, issues);
  const internalLinks = params.checkLinks
    ? extractInternalLinks({
        html,
        pageUrl: params.pageUrl,
        expectedCanonicalOrigin: params.expectedCanonicalOrigin,
        rewriteOrigin: params.rewriteOrigin,
      })
    : [];

  return {
    page: {
      url: params.pageUrl,
      status: fetched.status,
      redirectChain: fetched.redirectChain,
      title: parsed.title,
      description: parsed.description,
      canonical: parsed.canonical,
      ogTitle: parsed.ogTitle,
      ogDescription: parsed.ogDescription,
      ogImage: parsed.ogImage,
      jsonLdCount: jsonLd.count,
      jsonLdTypes: jsonLd.types,
      issues,
    },
    jsonLdImageUrls: jsonLd.imageUrls,
    internalLinks,
  };
}

function tallyIssues(
  siteIssues: readonly SeoIssue[],
  pages: readonly PageSeoAudit[],
): { errors: number; warnings: number } {
  let errors = 0;
  let warnings = 0;
  const allIssues = [...siteIssues, ...pages.flatMap((page) => page.issues)];
  for (const issue of allIssues) {
    if (issue.severity === "error") {
      errors += 1;
    } else {
      warnings += 1;
    }
  }
  return { errors, warnings };
}

export async function auditSite(
  options: SeoAuditOptions,
): Promise<SeoAuditResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const limit = options.limit ?? 100;
  const concurrency = options.concurrency ?? 8;
  const checkLinks = options.checkLinks ?? true;
  const maxLinks = options.maxLinks ?? DEFAULT_MAX_LINKS;
  const checkAi = options.checkAi ?? true;
  const parsedTarget = new URL(options.targetUrl);
  const baseOrigin = parsedTarget.origin;
  const rewriteOrigin =
    options.rewriteSitemapOriginTo === undefined
      ? isLoopbackOrigin(baseOrigin)
        ? baseOrigin
        : null
      : new URL(options.rewriteSitemapOriginTo).origin;

  const siteIssues: SeoIssue[] = [];
  const robots = await fetchRobots({
    baseOrigin,
    checkAi,
    fetchImpl,
    siteIssues,
  });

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

  const [llms, internalAudits] = await Promise.all([
    checkAi
      ? auditLlmsTxt({
          baseOrigin,
          discoveredSiteOrigin: sitemapData.discoveredSiteOrigin,
          rewriteOrigin,
          concurrency,
          fetchImpl,
          siteIssues,
        })
      : Promise.resolve(emptyLlmsAudit()),
    runWithConcurrency(urlsToAudit, concurrency, (pageUrl) =>
      auditSinglePage({
        pageUrl,
        expectedCanonicalOrigin,
        rewriteOrigin,
        checkLinks,
        fetchImpl,
      }),
    ),
  ]);

  const pages = internalAudits.map((entry) => entry.page);
  const pageByUrl = new Map(pages.map((page) => [page.url, page]));

  const [ogSummary, jsonLdImageSummary, linkSummary] = await Promise.all([
    verifyReferencedImages({
      pages,
      imageLists: pages.map((page) =>
        page.ogImage === null ? [] : [page.ogImage],
      ),
      kind: {
        invalidCode: "invalid-og-image",
        brokenCode: "broken-og-image",
        label: "og:image",
      },
      rewriteOrigin,
      discoveredSiteOrigin: sitemapData.discoveredSiteOrigin,
      concurrency,
      fetchImpl,
    }),
    verifyReferencedImages({
      pages,
      imageLists: internalAudits.map((entry) => entry.jsonLdImageUrls),
      kind: {
        invalidCode: "json-ld-invalid-image",
        brokenCode: "json-ld-broken-image",
        label: "JSON-LD image/logo",
      },
      rewriteOrigin,
      discoveredSiteOrigin: sitemapData.discoveredSiteOrigin,
      concurrency,
      fetchImpl,
    }),
    checkLinks
      ? verifyInternalLinks({
          pageLinks: internalAudits.map((entry) => ({
            pageUrl: entry.page.url,
            links: entry.internalLinks,
          })),
          maxLinks,
          concurrency,
          fetchImpl,
          onIssue: (pageUrl, issue) => {
            pageByUrl.get(pageUrl)?.issues.push(issue);
          },
        })
      : Promise.resolve({ checked: 0, broken: 0, redirectChains: 0 }),
  ]);

  return {
    targetUrl: parsedTarget.toString(),
    robots,
    llms,
    sitemapsChecked: sitemapData.sitemapsChecked,
    urlsDiscovered: sitemapData.pageUrls.length,
    urlsAudited: pages.length,
    ogImagesChecked: ogSummary.checked,
    ogImagesBroken: ogSummary.broken,
    jsonLdImagesChecked: jsonLdImageSummary.checked,
    jsonLdImagesBroken: jsonLdImageSummary.broken,
    internalLinksChecked: linkSummary.checked,
    internalLinksBroken: linkSummary.broken,
    internalLinkRedirectChains: linkSummary.redirectChains,
    siteIssues,
    pages,
    summary: tallyIssues(siteIssues, pages),
  };
}
