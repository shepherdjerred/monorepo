export type MatchSiteUrlOptions = {
  readonly input: string;
  readonly available: readonly string[];
  readonly emptyMessage: string;
  readonly serviceName: string;
  readonly bareCandidates: (bareDomain: string) => readonly string[];
  readonly skipBarePrefix?: string | undefined;
};

/**
 * Resolve a user-supplied domain or URL against an exact or case-insensitive
 * list of verified properties in a search console service.
 */
export function matchVerifiedSiteUrl(options: MatchSiteUrlOptions): string {
  const trimmed = options.input.trim();
  if (trimmed.length === 0) {
    throw new Error(options.emptyMessage);
  }

  const candidates: string[] = [trimmed];
  if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) {
    const withSlash = trimmed.endsWith("/") ? trimmed : `${trimmed}/`;
    const withoutSlash = trimmed.endsWith("/") ? trimmed.slice(0, -1) : trimmed;
    candidates.push(withSlash, withoutSlash);
  } else if (
    options.skipBarePrefix === undefined ||
    !trimmed.startsWith(options.skipBarePrefix)
  ) {
    const bare = trimmed.replace(/\/+$/u, "");
    candidates.push(...options.bareCandidates(bare));
  }

  for (const candidate of candidates) {
    const exact = options.available.find((url) => url === candidate);
    if (exact !== undefined) {
      return exact;
    }
  }

  for (const candidate of candidates) {
    const lower = candidate.toLowerCase();
    const ci = options.available.find((url) => url.toLowerCase() === lower);
    if (ci !== undefined) {
      return ci;
    }
  }

  const list =
    options.available.length > 0 ? options.available.join(", ") : "(none)";
  throw new Error(
    `Site "${trimmed}" is not accessible in ${options.serviceName}. Accessible sites: ${list}`,
  );
}
