import { z } from "zod";
import type { CustomRouteRule } from "./schemas.ts";
import rawSiteRoutes from "./site-routes.json" with { type: "json" };

const RouteRuleSchema = z.object({
  pattern: z.string().min(1),
  projectSlug: z.string().min(1),
  label: z.string().min(1),
});

const SiteRoutesConfigSchema = z.object({
  defaultTrackerUrl: z.url(),
  firstPartyHostPatterns: z.array(z.string().min(1)),
  optionalHostPatterns: z.array(z.string().min(1)),
  builtinRoutes: z.array(RouteRuleSchema),
});

const siteRoutes = SiteRoutesConfigSchema.parse(rawSiteRoutes);

/**
 * First-party host patterns for passive console/network trace capture and
 * Tracker API submission. Shared with the MV3 manifest so host permissions
 * stay narrow and explicit for Chrome Web Store review.
 */
export const FIRST_PARTY_HOST_PATTERNS: readonly string[] =
  siteRoutes.firstPartyHostPatterns;

export const OPTIONAL_HOST_PATTERNS: readonly string[] =
  siteRoutes.optionalHostPatterns;

export const BUILTIN_SITE_ROUTES: readonly z.infer<typeof RouteRuleSchema>[] =
  siteRoutes.builtinRoutes;

export function matchHostPattern(
  hostname: string,
  rawPattern: string,
): boolean {
  const host = hostname.trim().toLowerCase();
  const pattern = rawPattern.trim().toLowerCase();
  if (host.length === 0 || pattern.length === 0) return false;
  if (pattern.startsWith("*.")) {
    const suffix = pattern.slice(2);
    return host.endsWith(`.${suffix}`) && host.length > suffix.length + 1;
  }
  return host === pattern;
}

export function extractHostname(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function resolveProjectForUrl(
  url: string,
  customRoutes: readonly CustomRouteRule[] = [],
): string | null {
  const hostname = extractHostname(url);
  if (hostname === null) return null;

  for (const rule of customRoutes) {
    if (matchHostPattern(hostname, rule.pattern)) {
      return rule.projectSlug;
    }
  }
  for (const rule of BUILTIN_SITE_ROUTES) {
    if (matchHostPattern(hostname, rule.pattern)) {
      return rule.projectSlug;
    }
  }
  return null;
}

export function siteLabelForUrl(url: string): string {
  const hostname = extractHostname(url);
  if (hostname === null) return "Web";
  for (const rule of BUILTIN_SITE_ROUTES) {
    if (matchHostPattern(hostname, rule.pattern)) {
      return rule.label;
    }
  }
  return hostname.replace(/^www\./u, "");
}
