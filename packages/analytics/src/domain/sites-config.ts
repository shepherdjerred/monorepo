import {
  AnalyticsSitesConfigSchema,
  type AnalyticsSiteConfigEntry,
} from "#shared/ingest-contract.ts";

export type ResolvedSitesCatalog = {
  readonly sites: readonly AnalyticsSiteConfigEntry[];
  readonly allowedHosts: ReadonlySet<string>;
  readonly allowedOrigins: ReadonlySet<string>;
  readonly hostToSiteKey: ReadonlyMap<string, string>;
  readonly siteKeyToHostname: ReadonlyMap<string, string>;
  readonly projectToken: string | null;
};

/**
 * Parses `config/analytics-sites.json` data into lookup maps for host allowlist
 * enforcement, CORS origin checks, and siteKey resolution.
 */
export function buildSitesCatalog(raw: unknown): ResolvedSitesCatalog {
  const parsed = AnalyticsSitesConfigSchema.parse(raw);
  const allowedHosts = new Set<string>();
  const allowedOrigins = new Set<string>();
  const hostToSiteKey = new Map<string, string>();
  const siteKeyToHostname = new Map<string, string>();

  for (const site of parsed.sites) {
    const primary = site.hostname.toLowerCase();
    siteKeyToHostname.set(site.key, primary);
    const hosts = [
      primary,
      ...(site.aliases ?? []).map((h) => h.toLowerCase()),
    ];
    for (const host of hosts) {
      allowedHosts.add(host);
      allowedOrigins.add(`https://${host}`);
      hostToSiteKey.set(host, site.key);
    }
  }

  return {
    sites: parsed.sites,
    allowedHosts,
    allowedOrigins,
    hostToSiteKey,
    siteKeyToHostname,
    projectToken: parsed.projectToken ?? null,
  };
}
