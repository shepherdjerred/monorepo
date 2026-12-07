import {
  auditSite,
  type SeoAuditOptions,
  type SeoAuditResult,
} from "#lib/seo/audit.ts";
import {
  fetchAnalyticsSection,
  fetchBingSection,
  fetchEdgeSection,
  fetchGscSection,
} from "./report-sources.ts";
import type {
  AnalyticsSectionData,
  BingSectionData,
  BuildInsightsReportDeps,
  EdgeSectionData,
  GscSectionData,
  InsightsReport,
  InsightsTarget,
  SectionResult,
  SeoSectionData,
} from "./report-types.ts";

const SITE_ALIASES: Readonly<Record<string, string>> = {
  "sjer-red": "sjer.red",
  "scout-marketing": "scout-for-lol.com",
  "scout-for-lol": "scout-for-lol.com",
  "ts-mc-docs": "docs.ts-mc.net",
  "storm-forum": "ts-mc.net",
  "ts-mc": "ts-mc.net",
  "better-skill-capped": "better-skill-capped.com",
  "glitter-boys": "glitter-boys.com",
  "cooklang-rich-preview": "cook.sjer.red",
  "cross-compilers-site": "cross-compilers.sjer.red",
  "docs-wiki": "wiki.sjer.red",
  wiki: "wiki.sjer.red",
  "landing-pages": "public.ts-mc.net",
  "statically-typed": "statically-typed.com",
  resume: "resume.sjer.red",
  webring: "webring.sjer.red",
  "stocks-sjer-red": "stocks.sjer.red",
};

function deriveApexZone(host: string): string {
  const parts = host.split(".").filter((part) => part.length > 0);
  return parts.length <= 2 ? host : parts.slice(-2).join(".");
}

/** Resolve a domain, URL, sc-domain property, or package alias to canonical host/zone/origin. */
export function resolveInsightsTarget(input: string): InsightsTarget {
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    throw new Error("Site argument cannot be empty.");
  }
  const aliasMatch = SITE_ALIASES[trimmed.toLowerCase()];
  const candidate = aliasMatch ?? trimmed;

  let host: string;
  if (candidate.toLowerCase().startsWith("sc-domain:")) {
    host = candidate.slice("sc-domain:".length).replace(/\/+$/u, "");
  } else if (/^https?:\/\//iu.test(candidate)) {
    host = new URL(candidate).hostname;
  } else {
    host = candidate.replace(/\/.*$/u, "");
  }
  host = host.toLowerCase();
  if (host.length === 0 || !host.includes(".")) {
    throw new Error(
      `Cannot resolve "${input}" to a site hostname. Pass a domain (e.g. sjer.red, docs.ts-mc.net) or a known package alias.`,
    );
  }

  return {
    input: trimmed,
    host,
    apexZone: deriveApexZone(host),
    originUrl: `https://${host}/`,
  };
}

function unwrapSettled<T>(
  settled: PromiseSettledResult<SectionResult<T>>,
  label: string,
): SectionResult<T> {
  if (settled.status === "fulfilled") {
    return settled.value;
  }
  const detail =
    settled.reason instanceof Error
      ? settled.reason.message
      : String(settled.reason);
  return {
    status: "unavailable",
    reason: `${label} failed: ${detail}`,
  };
}

function applySitemapNotices(params: {
  robotsSitemaps: readonly string[];
  gsc: SectionResult<GscSectionData>;
  bing: SectionResult<BingSectionData>;
  highlights: string[];
}): {
  gsc: SectionResult<GscSectionData>;
  bing: SectionResult<BingSectionData>;
} {
  let gsc = params.gsc;
  if (gsc.status === "ok") {
    if (params.robotsSitemaps.length > 0 && gsc.data.sitemapsCount === 0) {
      const notice = `robots.txt declares ${String(params.robotsSitemaps.length)} sitemap(s), but 0 sitemaps are registered in GSC (read-only notice; submit once in Search Console UI if desired).`;
      gsc = { status: "ok", data: { ...gsc.data, sitemapNotice: notice } };
      params.highlights.push(`GSC: ${notice}`);
    }
    if (gsc.data.strikingDistanceQueries.length > 0) {
      params.highlights.push(
        `GSC: ${String(gsc.data.strikingDistanceQueries.length)} striking-distance query(ies) (pos 5-20, CTR < 3%).`,
      );
    }
  }

  let bing = params.bing;
  if (
    bing.status === "ok" &&
    params.robotsSitemaps.length > 0 &&
    bing.data.sitemapsCount === 0
  ) {
    const notice = `robots.txt declares ${String(params.robotsSitemaps.length)} sitemap(s), but 0 sitemaps are registered in Bing Webmaster Tools.`;
    bing = { status: "ok", data: { ...bing.data, sitemapNotice: notice } };
    params.highlights.push(`Bing: ${notice}`);
  }

  return { gsc, bing };
}

function appendEdgeAndSeoHighlights(params: {
  edge: SectionResult<EdgeSectionData>;
  analytics: SectionResult<AnalyticsSectionData>;
  seo: SectionResult<SeoSectionData>;
  highlights: string[];
}): void {
  if (params.edge.status === "ok") {
    for (const bot of params.edge.data.bots) {
      if (
        bot.category === "ai-search" &&
        bot.requests >= 5 &&
        bot.errors5xx / bot.requests >= 0.05
      ) {
        params.highlights.push(
          `Edge: AI search bot ${bot.botName} saw ${String(bot.errors5xx)}/${String(bot.requests)} 5xx responses (${String(bot.errorRatePct)}% total error rate).`,
        );
      }
    }
    if (
      params.analytics.status === "ok" &&
      params.analytics.data.aiReferrals !== null
    ) {
      params.highlights.push(
        `AI Funnel: ${String(params.edge.data.aiSearchRequests)} AI-search edge crawls (${String(params.edge.data.adaptiveDays)}d) -> ${String(params.analytics.data.aiReferrals.pageviews)} AI-referred pageviews (${String(params.analytics.data.aiReferrals.sharePercent)}% of site traffic).`,
      );
    }
  }

  if (params.seo.status === "ok") {
    if (params.seo.data.errors > 0) {
      params.highlights.push(
        `SEO: ${String(params.seo.data.errors)} error(s) and ${String(params.seo.data.warnings)} warning(s) across ${String(params.seo.data.urlsAudited)} page(s).`,
      );
    }
    if (params.seo.data.aiSearchBlocked.length > 0) {
      params.highlights.push(
        `SEO: robots.txt blocks AI search/citation bot(s): ${params.seo.data.aiSearchBlocked.join(", ")}.`,
      );
    }
  }
}

async function fetchSeoSection(params: {
  target: InsightsTarget;
  skipSeo: boolean;
  auditSiteImpl: (options: SeoAuditOptions) => Promise<SeoAuditResult>;
}): Promise<SectionResult<SeoSectionData>> {
  if (params.skipSeo) {
    return { status: "skipped", reason: "Skipped via --skip-seo" };
  }

  const audit = await params.auditSiteImpl({
    targetUrl: params.target.originUrl,
    limit: 10,
    maxLinks: 30,
  });

  const allIssues = [
    ...audit.siteIssues,
    ...audit.pages.flatMap((page) => page.issues),
  ].sort((a, b) =>
    a.severity === b.severity ? 0 : a.severity === "error" ? -1 : 1,
  );

  return {
    status: "ok",
    data: {
      urlsAudited: audit.urlsAudited,
      urlsDiscovered: audit.urlsDiscovered,
      errors: audit.summary.errors,
      warnings: audit.summary.warnings,
      robotsSitemaps: audit.robots.sitemaps,
      searchBlocked: audit.robots.aiPolicy.searchBlocked,
      aiSearchBlocked: audit.robots.aiPolicy.aiSearchBlocked,
      aiTrainingBlocked: audit.robots.aiPolicy.aiTrainingBlocked,
      llmsFound: audit.llms.found,
      llmsLinksBroken: audit.llms.linksBroken,
      ogImagesBroken: audit.ogImagesBroken,
      jsonLdImagesBroken: audit.jsonLdImagesBroken,
      internalLinksBroken: audit.internalLinksBroken,
      internalLinkRedirectChains: audit.internalLinkRedirectChains,
      topIssues: allIssues.slice(0, 10).map((issue) => ({
        severity: issue.severity,
        code: issue.code,
        message: issue.message,
      })),
    },
  };
}

/** Join GSC, Bing, Cloudflare Edge, First-Party Analytics, and live SEO check concurrently. */
export async function buildInsightsReport(
  options: {
    readonly site: string;
    readonly days?: number | undefined;
    readonly skipSeo?: boolean | undefined;
  },
  deps: BuildInsightsReportDeps = {},
): Promise<InsightsReport> {
  const target = resolveInsightsTarget(options.site);
  const days = options.days ?? 28;
  const skipSeo = options.skipSeo ?? false;
  const now = (deps.now ?? (() => new Date()))();
  const auditSiteImpl = deps.auditSiteImpl ?? auditSite;

  const [gscRes, bingRes, edgeRes, analyticsRes, seoRes] =
    await Promise.allSettled([
      fetchGscSection({
        target,
        days,
        now,
        client: deps.gsc,
        unavailableReason: deps.gscUnavailableReason,
      }),
      fetchBingSection({
        target,
        days,
        now,
        client: deps.bing,
        unavailableReason: deps.bingUnavailableReason,
      }),
      fetchEdgeSection({
        target,
        days,
        now,
        client: deps.edge,
        unavailableReason: deps.edgeUnavailableReason,
      }),
      fetchAnalyticsSection({
        target,
        days,
        client: deps.analytics,
        unavailableReason: deps.analyticsUnavailableReason,
      }),
      fetchSeoSection({ target, skipSeo, auditSiteImpl }),
    ]);

  const rawGsc = unwrapSettled(gscRes, "Google Search Console");
  const rawBing = unwrapSettled(bingRes, "Bing Webmaster Tools");
  const edge = unwrapSettled(edgeRes, "Cloudflare Edge");
  const analytics = unwrapSettled(analyticsRes, "First-Party Analytics");
  const seo = unwrapSettled(seoRes, "SEO Check");

  const highlights: string[] = [];
  const robotsSitemaps = seo.status === "ok" ? seo.data.robotsSitemaps : [];
  const { gsc, bing } = applySitemapNotices({
    robotsSitemaps,
    gsc: rawGsc,
    bing: rawBing,
    highlights,
  });
  appendEdgeAndSeoHighlights({ edge, analytics, seo, highlights });

  return {
    target,
    days,
    generatedAt: now.toISOString(),
    highlights,
    gsc,
    bing,
    edge,
    analytics,
    seo,
  };
}
