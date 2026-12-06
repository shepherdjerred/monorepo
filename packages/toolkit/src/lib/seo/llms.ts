import { rewriteUrlOrigin, type SeoIssue } from "./html.ts";
import { checkResourceOk, runWithConcurrency } from "./http.ts";

const MAX_LLMS_LINKS = 20;

export type LlmsTxtAudit = {
  readonly found: boolean;
  readonly status: number | null;
  readonly hasHeading: boolean;
  readonly linksChecked: number;
  readonly linksBroken: number;
  readonly fullFound: boolean;
  readonly fullStatus: number | null;
};

export function emptyLlmsAudit(): LlmsTxtAudit {
  return {
    found: false,
    status: null,
    hasHeading: false,
    linksChecked: 0,
    linksBroken: 0,
    fullFound: false,
    fullStatus: null,
  };
}

function hasMarkdownHeading(body: string): boolean {
  return /^#\s+\S/mu.test(body);
}

function resolveSameOriginMarkdownLink(
  rawHref: string,
  baseOrigin: string,
  allowedOrigins: ReadonlySet<string>,
): string | null {
  if (
    rawHref.length === 0 ||
    rawHref.startsWith("#") ||
    rawHref.startsWith("mailto:")
  ) {
    return null;
  }
  let resolved: URL;
  try {
    resolved = new URL(rawHref, `${baseOrigin}/`);
  } catch {
    return null;
  }
  if (
    (resolved.protocol !== "http:" && resolved.protocol !== "https:") ||
    !allowedOrigins.has(resolved.origin)
  ) {
    return null;
  }
  resolved.hash = "";
  return resolved.toString();
}

/** Extract up to `maxLinks` unique same-origin markdown links from llms.txt. */
export function extractSameOriginMarkdownLinks(params: {
  markdown: string;
  baseOrigin: string;
  siteOrigin: string | null;
  maxLinks?: number;
}): string[] {
  const allowedOrigins = new Set<string>([params.baseOrigin]);
  if (params.siteOrigin !== null) {
    allowedOrigins.add(params.siteOrigin);
  }
  const originForRelative = params.siteOrigin ?? params.baseOrigin;
  const cap = params.maxLinks ?? MAX_LLMS_LINKS;
  const seen = new Set<string>();
  const results: string[] = [];

  for (const match of params.markdown.matchAll(
    /\[[^\]]+\]\(([^)\s]+)(?:\s+"[^"]*")?\)/gu,
  )) {
    const normalized = resolveSameOriginMarkdownLink(
      match[1]?.trim() ?? "",
      originForRelative,
      allowedOrigins,
    );
    if (normalized === null || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    results.push(normalized);
    if (results.length >= cap) {
      break;
    }
  }

  return results;
}

async function auditLlmsFull(params: {
  baseOrigin: string;
  fetchImpl: typeof fetch;
  siteIssues: SeoIssue[];
}): Promise<{ found: boolean; status: number | null }> {
  const fullUrl = `${params.baseOrigin}/llms-full.txt`;
  try {
    const res = await params.fetchImpl(fullUrl, { method: "GET" });
    if (res.status === 404) {
      return { found: false, status: 404 };
    }
    if (!res.ok) {
      params.siteIssues.push({
        severity: "warning",
        code: "llms-full-fetch-error",
        message: `/llms-full.txt returned HTTP ${String(res.status)}`,
        url: fullUrl,
      });
      return { found: false, status: res.status };
    }
    const rawBody = await res.text();
    const text = rawBody.trim();
    if (text.length === 0) {
      params.siteIssues.push({
        severity: "error",
        code: "llms-full-empty",
        message: "/llms-full.txt returned HTTP 200 but is empty",
        url: fullUrl,
      });
    } else if (!hasMarkdownHeading(text)) {
      params.siteIssues.push({
        severity: "warning",
        code: "llms-full-missing-heading",
        message:
          "/llms-full.txt is missing a top-level Markdown heading (# ...)",
        url: fullUrl,
      });
    }
    return { found: true, status: res.status };
  } catch {
    return { found: false, status: null };
  }
}

/** Audit `/llms.txt` (and `/llms-full.txt` if present) and verify up to 20 same-origin markdown links. */
export async function auditLlmsTxt(params: {
  baseOrigin: string;
  discoveredSiteOrigin: string | null;
  rewriteOrigin: string | null;
  concurrency: number;
  fetchImpl: typeof fetch;
  siteIssues: SeoIssue[];
}): Promise<LlmsTxtAudit> {
  const llmsUrl = `${params.baseOrigin}/llms.txt`;
  let response: Response;
  try {
    response = await params.fetchImpl(llmsUrl, { method: "GET" });
  } catch (error) {
    params.siteIssues.push({
      severity: "warning",
      code: "llms-txt-fetch-error",
      message: `Failed to fetch /llms.txt: ${error instanceof Error ? error.message : String(error)}`,
      url: llmsUrl,
    });
    return emptyLlmsAudit();
  }

  if (response.status === 404) {
    const full = await auditLlmsFull(params);
    return {
      found: false,
      status: 404,
      hasHeading: false,
      linksChecked: 0,
      linksBroken: 0,
      fullFound: full.found,
      fullStatus: full.status,
    };
  }

  if (!response.ok) {
    params.siteIssues.push({
      severity: "warning",
      code: "llms-txt-fetch-error",
      message: `/llms.txt returned HTTP ${String(response.status)}`,
      url: llmsUrl,
    });
    return {
      ...emptyLlmsAudit(),
      status: response.status,
    };
  }

  const body = await response.text();
  const trimmed = body.trim();
  const hasHeading = hasMarkdownHeading(trimmed);
  if (trimmed.length === 0) {
    params.siteIssues.push({
      severity: "error",
      code: "llms-txt-empty",
      message: "/llms.txt returned HTTP 200 but is empty",
      url: llmsUrl,
    });
  } else if (!hasHeading) {
    params.siteIssues.push({
      severity: "warning",
      code: "llms-txt-missing-heading",
      message: "/llms.txt is missing a top-level Markdown heading (# ...)",
      url: llmsUrl,
    });
  }

  const links = extractSameOriginMarkdownLinks({
    markdown: body,
    baseOrigin: params.baseOrigin,
    siteOrigin: params.discoveredSiteOrigin,
    maxLinks: MAX_LLMS_LINKS,
  });

  let linksBroken = 0;
  await runWithConcurrency(links, params.concurrency, async (linkUrl) => {
    const fetchTarget =
      params.rewriteOrigin === null
        ? linkUrl
        : rewriteUrlOrigin(linkUrl, params.rewriteOrigin);
    const check = await checkResourceOk(fetchTarget, params.fetchImpl);
    if (!check.ok) {
      linksBroken += 1;
      params.siteIssues.push({
        severity: "error",
        code: "llms-txt-broken-link",
        message: `/llms.txt link "${linkUrl}" failed verification (${check.detail})`,
        url: llmsUrl,
      });
    }
  });

  const full = await auditLlmsFull(params);
  return {
    found: true,
    status: response.status,
    hasHeading,
    linksChecked: links.length,
    linksBroken,
    fullFound: full.found,
    fullStatus: full.status,
  };
}
