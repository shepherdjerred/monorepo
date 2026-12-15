import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";
import type { RenovateLink } from "@shepherdjerred/ops-model/facets.ts";
import { sanitizePublicHttpsUrl } from "./http-safety.ts";
import type { ResolvedRegistryInfo } from "./registry-resolver.ts";
import { sanitizeHttpsUrl } from "./semver-utils.ts";
import type { ResolvedRenovateCandidate } from "./version-resolver.ts";

const LINK_VERIFY_TIMEOUT_MS = 5000;
const LINK_VERIFY_ACCEPT =
  "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8";

export function isNpmPackageUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    return (
      (host === "npmjs.com" || host === "www.npmjs.com") &&
      parsed.pathname.startsWith("/package/")
    );
  } catch {
    return false;
  }
}

export function buildFallbackLinks(
  candidate: ResolvedRenovateCandidate,
  registry: ResolvedRegistryInfo,
): RenovateLink[] {
  const links: RenovateLink[] = [...(registry.bestLinks ?? [])];
  if (registry.githubRepo !== undefined) {
    links.push({
      kind: "repo",
      label: `${registry.githubRepo.owner}/${registry.githubRepo.name}`,
      url: `https://github.com/${registry.githubRepo.owner}/${registry.githubRepo.name}`,
    });
  }
  const changelog = sanitizeHttpsUrl(
    registry.changelogUrl ?? candidate.changelogUrl,
  );
  if (changelog !== undefined) {
    links.push({ kind: "changelog", label: "Changelog", url: changelog });
  }
  const homepage = sanitizeHttpsUrl(
    registry.homepageUrl ?? candidate.sourceUrl,
  );
  if (homepage !== undefined) {
    links.push({ kind: "docs", label: "Upstream homepage", url: homepage });
  }
  return links;
}

function isTrustedRepoRootUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    return (
      host === "github.com" &&
      parsed.pathname.split("/").filter(Boolean).length === 2
    );
  } catch {
    return false;
  }
}

async function probeUrlReturns200(
  url: string,
  fetchImpl: Fetch,
): Promise<boolean> {
  const safe = sanitizePublicHttpsUrl(url);
  if (safe === undefined) return false;
  const headers = {
    Accept: LINK_VERIFY_ACCEPT,
    "User-Agent": "shepherdjerred-temporal-renovate-delta/2.0",
  };
  try {
    const head = await fetchImpl(safe, {
      method: "HEAD",
      redirect: "follow",
      headers,
      signal: AbortSignal.timeout(LINK_VERIFY_TIMEOUT_MS),
    });
    await head.body?.cancel();
    if (head.status === 200) return true;
  } catch {
    // Fall back to GET when HEAD fails or is rejected.
  }
  try {
    const get = await fetchImpl(safe, {
      method: "GET",
      redirect: "follow",
      headers,
      signal: AbortSignal.timeout(LINK_VERIFY_TIMEOUT_MS),
    });
    await get.body?.cancel();
    return get.status === 200;
  } catch {
    return false;
  }
}

/**
 * Filter out Cloudflare-blocked npmjs.com URLs when alternatives exist and
 * drop any unverified fallback URL that does not return HTTP 200.
 */
export async function filterAndVerifyBestLinks(input: {
  readonly links: readonly RenovateLink[];
  readonly preverifiedUrls: ReadonlySet<string>;
  readonly fetchImpl: Fetch | undefined;
  readonly verifyHttp: boolean;
}): Promise<RenovateLink[]> {
  const nonNpm = input.links.filter((link) => !isNpmPackageUrl(link.url));
  const candidates = nonNpm.length > 0 ? nonNpm : [...input.links];
  if (!input.verifyHttp) return candidates;
  const fetchImpl = input.fetchImpl ?? fetch;
  const verified: RenovateLink[] = [];
  for (const link of candidates) {
    if (input.preverifiedUrls.has(link.url) || isTrustedRepoRootUrl(link.url)) {
      verified.push(link);
      continue;
    }
    if (await probeUrlReturns200(link.url, fetchImpl)) {
      verified.push(link);
    }
  }
  return verified;
}
