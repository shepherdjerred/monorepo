import { parseTagAttributes, rewriteUrlOrigin, type SeoIssue } from "./html.ts";
import { checkUrlWithRedirects, runWithConcurrency } from "./http.ts";

export type InternalLinkAuditSummary = {
  readonly checked: number;
  readonly broken: number;
  readonly redirectChains: number;
};

const SKIP_PROTOCOLS = ["mailto", "tel", "javascript", "data"].map(
  (scheme) => `${scheme}:`,
);

/** Extract unique same-origin `<a href="...">` URLs from a page's HTML. */
export function extractInternalLinks(params: {
  html: string;
  pageUrl: string;
  expectedCanonicalOrigin: string;
  rewriteOrigin: string | null;
}): string[] {
  const pageOrigin = new URL(params.pageUrl).origin;
  const allowedOrigins = new Set([pageOrigin, params.expectedCanonicalOrigin]);
  const seen = new Set<string>();
  const links: string[] = [];

  for (const match of params.html.matchAll(/<a\b([^>]*)>/giu)) {
    const attrs = parseTagAttributes(match[1] ?? "");
    const rawHref = attrs["href"]?.trim() ?? "";
    if (
      rawHref.length === 0 ||
      rawHref.startsWith("#") ||
      SKIP_PROTOCOLS.some((prefix) => rawHref.toLowerCase().startsWith(prefix))
    ) {
      continue;
    }

    let resolved: URL;
    try {
      resolved = new URL(rawHref, params.pageUrl);
    } catch {
      continue;
    }
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
      continue;
    }
    if (!allowedOrigins.has(resolved.origin)) {
      continue;
    }
    resolved.hash = "";
    const target =
      params.rewriteOrigin !== null &&
      resolved.origin === params.expectedCanonicalOrigin
        ? rewriteUrlOrigin(resolved.toString(), params.rewriteOrigin)
        : resolved.toString();

    if (!seen.has(target)) {
      seen.add(target);
      links.push(target);
    }
  }

  return links;
}

/** Verify bounded unique internal links across audited pages via concurrent HEAD -> GET. */
export async function verifyInternalLinks(params: {
  pageLinks: readonly { pageUrl: string; links: readonly string[] }[];
  maxLinks: number;
  concurrency: number;
  fetchImpl: typeof fetch;
  onIssue: (pageUrl: string, issue: SeoIssue) => void;
}): Promise<InternalLinkAuditSummary> {
  if (params.maxLinks <= 0) {
    return { checked: 0, broken: 0, redirectChains: 0 };
  }

  const linkToPages = new Map<string, string[]>();
  for (const entry of params.pageLinks) {
    for (const linkUrl of entry.links) {
      const existing = linkToPages.get(linkUrl);
      if (existing === undefined) {
        if (linkToPages.size >= params.maxLinks) {
          continue;
        }
        linkToPages.set(linkUrl, [entry.pageUrl]);
      } else if (!existing.includes(entry.pageUrl)) {
        existing.push(entry.pageUrl);
      }
    }
  }

  let broken = 0;
  let redirectChains = 0;
  const entries = [...linkToPages.entries()];

  await runWithConcurrency(
    entries,
    params.concurrency,
    async ([linkUrl, sourcePages]) => {
      const outcome = await checkUrlWithRedirects(linkUrl, params.fetchImpl);
      if (outcome.hops >= 2) {
        redirectChains += 1;
        for (const sourcePage of sourcePages) {
          params.onIssue(sourcePage, {
            severity: "warning",
            code: "internal-link-redirect-chain",
            message: `Internal link "${linkUrl}" has a ${String(outcome.hops)}-hop redirect chain (${outcome.redirectChain.join(" ; ")})`,
            url: sourcePage,
          });
        }
      }

      if (!outcome.ok && (outcome.status === null || outcome.status >= 400)) {
        broken += 1;
        for (const sourcePage of sourcePages) {
          params.onIssue(sourcePage, {
            severity: "error",
            code: "broken-internal-link",
            message: `Broken internal link "${linkUrl}" (${outcome.detail})`,
            url: sourcePage,
          });
        }
      }
    },
  );

  return { checked: entries.length, broken, redirectChains };
}
