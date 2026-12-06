import { z } from "zod/v4";

/** Crawl-policy classification for a live site-health probe target. */
const SiteHealthVisibilitySchema = z.enum([
  "public",
  "hidden-static",
  "hidden-app",
]);

/** Individual live HTTP checks recorded as `site_health_check_ok{site,check}`. */
export type SiteHealthCheckName =
  | "root_ok"
  | "robots_ok"
  | "sitemap_ok"
  | "llms_ok"
  | "favicon_ok"
  | "not_found_ok"
  | "www_redirect_ok";

const HOSTNAME_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/u;

/**
 * One probed site and the live HTTP invariants the `site-health-audit-daily`
 * Schedule enforces. Changes go through a PR that updates the site's origin or
 * discovery assets alongside its expectation.
 */
export const SiteHealthTargetSchema = z.strictObject({
  /** Hostname probed over HTTPS; also used as the `site` Prometheus label. */
  host: z.string().regex(HOSTNAME_RE),
  visibility: SiteHealthVisibilitySchema,
  expectCsp: z.boolean(),
  expectRobotsTxt: z.boolean(),
  sitemapPath: z
    .string()
    .regex(/^\/.+$/u)
    .optional(),
  /**
   * Expected `Sitemap:` URL inside `/robots.txt` when an alias serves a
   * canonical host's bucket (e.g. `join.ts-mc.net` -> `public.ts-mc.net`).
   * Defaults to `https://${host}${sitemapPath}` when `sitemapPath` is set.
   */
  expectedRobotsSitemapUrl: z.url().optional(),
  expectLlmsTxt: z.boolean(),
  expectFaviconIco: z.boolean(),
  expectReal404: z.boolean(),
  checkWwwRedirect: z.boolean(),
});
export type SiteHealthTarget = z.infer<typeof SiteHealthTargetSchema>;

export type SiteHealthCheckResult = {
  readonly check: SiteHealthCheckName;
  readonly ok: boolean;
  readonly detail: string;
};

export type SiteHealthTargetResult = {
  readonly site: string;
  readonly checks: readonly SiteHealthCheckResult[];
  readonly failedChecks: readonly SiteHealthCheckName[];
};

export type SiteHealthReport = {
  readonly results: readonly SiteHealthTargetResult[];
  /** Failed checks formatted as `<site>:<check>`. */
  readonly regressions: readonly string[];
};

/** Parse `max-age=<seconds>` from a `Strict-Transport-Security` header. */
export function parseHstsMaxAge(
  headerValue: string | null,
): number | undefined {
  if (headerValue === null) return undefined;
  const match = /(?:^|[;\s])max-age\s*=\s*"?(\d+)"?/iu.exec(headerValue);
  if (match?.[1] === undefined) return undefined;
  const parsed = Number(match[1]);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

/** True when an `X-Robots-Tag` header contains a `noindex` directive. */
export function hasRobotsNoindexHeader(headerValue: string | null): boolean {
  return headerValue !== null && /\bnoindex\b/iu.test(headerValue);
}

/** True when HTML carries `<meta name="robots" content="...noindex...">`. */
export function hasNoindexMetaTag(html: string): boolean {
  const metaTags = html.match(/<meta\b[^>]*>/giu);
  if (metaTags === null) return false;
  return metaTags.some((tag) => {
    const hasRobotsName =
      /\bname\s*=\s*(?:"robots"|'robots'|robots[\s/>])/iu.test(tag);
    const hasNoindexContent =
      /\bcontent\s*=\s*(?:"[^"]*\bnoindex\b[^"]*"|'[^']*\bnoindex\b[^']*')/iu.test(
        tag,
      );
    return hasRobotsName && hasNoindexContent;
  });
}
