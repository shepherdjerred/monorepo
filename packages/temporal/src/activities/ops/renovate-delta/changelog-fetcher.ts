import type { GitHubClient } from "@shepherdjerred/ops-clients/github.ts";
import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";
import type {
  RenovateAttempt,
  RenovateEnrichmentReason,
  RenovateLink,
} from "@shepherdjerred/ops-model/facets.ts";
import {
  finalizeChangelogEvidence,
  hasIntermediateReleases,
  releaseNotesReason,
  type ChangelogEvidence,
} from "./evidence/changelog-result.ts";
import { fetchChangelogFileEvidence } from "./changelog-file-fetcher.ts";
import {
  collectGithubRepoStep,
  fetchCustomSourceEvidence,
  tryRegistryEmbeddedNotes,
} from "./custom-sources.ts";
import {
  buildFallbackLinks,
  filterAndVerifyBestLinks,
  isNpmPackageUrl,
} from "./link-verification.ts";
import {
  sameVersion,
  type ChangelogClient,
  type ChangelogLookupCache,
  type GithubEvidenceSlice,
  type TagLookupCache,
} from "./github-release-evidence.ts";
import {
  discoverOfficialReleaseNotes,
  isNoisyReleaseBody,
} from "./official-notes-finder.ts";
import {
  resolveUpstreamRegistryInfo,
  type ResolvedRegistryInfo,
} from "./registry-resolver.ts";
import { sanitizeHttpsUrl, sanitizeHttpsUrls } from "./semver-utils.ts";
import type { ResolvedRenovateCandidate } from "./version-resolver.ts";

export const MAX_CACHE_MISSES_PER_RUN = 40;
export const CHANGELOG_CONCURRENCY = 4;
const MAX_LINKS = 6;
const MAX_ATTEMPTS = 20;

const LINK_ORDER: Readonly<Record<RenovateLink["kind"], number>> = {
  announcement: 0,
  migration: 1,
  release: 2,
  changelog: 3,
  compare: 4,
  registry: 5,
  repo: 6,
  docs: 7,
};

function canonicalLinkKey(url: string): string {
  try {
    const parsed = new URL(url);
    const decodedPath = decodeURIComponent(parsed.pathname).replaceAll(
      /\/+$/gu,
      "",
    );
    return `${parsed.hostname.toLowerCase()}${decodedPath}${parsed.search}`;
  } catch {
    return url;
  }
}

export function dedupeRenovateLinks(
  links: readonly RenovateLink[],
): RenovateLink[] {
  const byKey = new Map<string, RenovateLink>();
  for (const link of links) {
    const safe = sanitizeHttpsUrl(link.url);
    if (safe === undefined) continue;
    const key = canonicalLinkKey(safe);
    const existing = byKey.get(key);
    if (
      existing === undefined ||
      (link.primary === true && existing.primary !== true) ||
      (existing.primary !== true &&
        LINK_ORDER[link.kind] < LINK_ORDER[existing.kind])
    ) {
      byKey.set(key, { ...link, url: safe });
    }
  }
  const all = [...byKey.values()];
  const nonNpm = all.filter((link) => !isNpmPackageUrl(link.url));
  const preferred = nonNpm.length > 0 ? nonNpm : all;
  return preferred
    .toSorted(
      (left, right) =>
        Number(right.primary === true) - Number(left.primary === true) ||
        LINK_ORDER[left.kind] - LINK_ORDER[right.kind],
    )
    .slice(0, MAX_LINKS);
}

function isDigestOnly(candidate: ResolvedRenovateCandidate): boolean {
  if (candidate.currentDigest === candidate.targetDigest) return false;
  const fromVersion = candidate.effectiveFromVersion ?? candidate.pinnedVersion;
  if (fromVersion === null) return false;
  return (
    sameVersion(fromVersion, candidate.targetVersion) ||
    fromVersion.trim().toLowerCase() ===
      candidate.targetVersion.trim().toLowerCase()
  );
}

function shouldFetchChangelogFile(
  current: GithubEvidenceSlice | undefined,
  registry: ResolvedRegistryInfo,
  candidate: ResolvedRenovateCandidate,
): boolean {
  const needsBetterEvidence =
    current === undefined ||
    !current.complete ||
    current.evidenceSource === "github-compare" ||
    current.evidenceSource === "github-tags";
  const hasSource =
    registry.githubRepo !== undefined ||
    registry.changelogUrl !== undefined ||
    candidate.changelogUrl !== undefined;
  return needsBetterEvidence && hasSource;
}

function bindRepoInfo(
  github: ChangelogClient,
): Pick<GitHubClient, "repoInfo"> | undefined {
  const fn = github.repoInfo;
  return fn === undefined
    ? undefined
    : { repoInfo: (req) => fn.call(github, req) };
}

function bindRawRepoFile(
  github: ChangelogClient,
): Pick<GitHubClient, "rawRepoFile"> | undefined {
  const fn = github.rawRepoFile;
  return fn === undefined
    ? undefined
    : { rawRepoFile: (req) => fn.call(github, req) };
}

async function tryChangelogFileStep(input: {
  readonly candidate: ResolvedRenovateCandidate;
  readonly registry: ResolvedRegistryInfo;
  readonly github: ChangelogClient;
  readonly fetchImpl: Fetch | undefined;
  readonly now: Date;
  readonly current: GithubEvidenceSlice | undefined;
  readonly attempts: RenovateAttempt[];
  readonly links: RenovateLink[];
  readonly preverifiedUrls: Set<string>;
}): Promise<GithubEvidenceSlice | undefined> {
  const { current, registry, candidate } = input;
  if (!shouldFetchChangelogFile(current, registry, candidate)) return current;
  const changelogUrl = registry.changelogUrl ?? candidate.changelogUrl;
  const rawFileClient = bindRawRepoFile(input.github);
  const found = await fetchChangelogFileEvidence({
    candidate,
    ...(registry.githubRepo === undefined
      ? {}
      : { githubRepo: registry.githubRepo }),
    ...(registry.repoDirectory === undefined
      ? {}
      : { repoDirectory: registry.repoDirectory }),
    ...(changelogUrl === undefined ? {} : { changelogUrl }),
    ...(rawFileClient === undefined ? {} : { github: rawFileClient }),
    ...(input.fetchImpl === undefined ? {} : { fetchImpl: input.fetchImpl }),
    now: input.now,
  });
  if (found === undefined) return current;
  input.attempts.push(...found.attempts);
  input.links.push({ kind: "changelog", label: found.label, url: found.url });
  input.preverifiedUrls.add(found.url);
  if (current?.complete === true && !found.complete) {
    return current;
  }
  const reason: RenovateEnrichmentReason = found.truncated
    ? "truncated"
    : found.complete
      ? "notes-found"
      : "tag-format-unmatched";
  return {
    evidenceSource: "changelog-file",
    text: found.text,
    compareUrl: current?.compareUrl,
    releaseUrls: sanitizeHttpsUrls([
      found.url,
      ...(current?.releaseUrls ?? []),
    ]),
    intermediateReleaseCount: found.matchedVersions.length,
    coveredVersions: found.matchedVersions,
    complete: found.complete,
    reason,
  };
}

function promoteOfficialEvidence(input: {
  readonly current: GithubEvidenceSlice | undefined;
  readonly article: string;
  readonly primaryUrl: string | undefined;
  readonly needsRangeEvidence: boolean;
}): GithubEvidenceSlice {
  const { current, article, primaryUrl } = input;
  const {
    text = "",
    compareUrl,
    releaseUrls = [],
    intermediateReleaseCount = 1,
    coveredVersions,
    verifiedCompareRange,
    complete: rangeComplete,
    reason,
  } = current ?? {};
  const complete = !input.needsRangeEvidence || rangeComplete === true;
  return {
    evidenceSource: "official-announcement",
    text: text === "" ? article : text,
    compareUrl,
    releaseUrls: sanitizeHttpsUrls([
      ...(primaryUrl === undefined ? [] : [primaryUrl]),
      ...releaseUrls,
    ]),
    intermediateReleaseCount,
    coveredVersions,
    verifiedCompareRange,
    complete,
    reason: releaseNotesReason(complete, reason),
  };
}

function shouldPromoteOfficialNotes(
  evidence: GithubEvidenceSlice | undefined,
  primaryLink: RenovateLink | undefined,
): boolean {
  return (
    evidence === undefined ||
    !evidence.complete ||
    primaryLink?.kind === "announcement" ||
    isNoisyReleaseBody(evidence.text)
  );
}

async function applyOfficialNotesStep(input: {
  readonly candidate: ResolvedRenovateCandidate;
  readonly registry: ResolvedRegistryInfo;
  readonly evidence: GithubEvidenceSlice | undefined;
  readonly unresolvedReferences: readonly string[];
  readonly fetchImpl: Fetch | undefined;
  readonly now: Date;
  readonly links: RenovateLink[];
  readonly attempts: RenovateAttempt[];
  readonly preverifiedUrls: Set<string>;
}): Promise<{
  readonly evidence: GithubEvidenceSlice | undefined;
  readonly officialAnnouncementText: string | undefined;
}> {
  const official = await discoverOfficialReleaseNotes({
    candidate: input.candidate,
    releaseText: [
      input.evidence?.text ?? "",
      ...input.unresolvedReferences,
    ].join("\n\n"),
    ...(input.registry.homepageUrl === undefined
      ? {}
      : { homepageUrl: input.registry.homepageUrl }),
    ...(input.fetchImpl === undefined ? {} : { fetchImpl: input.fetchImpl }),
    now: input.now,
  });
  input.attempts.push(...official.attempts);
  if (official.primaryLink !== undefined) {
    input.links.push({ ...official.primaryLink, primary: true });
    input.preverifiedUrls.add(official.primaryLink.url);
  }
  for (const extra of official.extraLinks) {
    input.links.push(extra);
    input.preverifiedUrls.add(extra.url);
  }
  const article = official.articleText?.trim();
  if (article === undefined || article === "") {
    return { evidence: input.evidence, officialAnnouncementText: undefined };
  }
  return {
    officialAnnouncementText: article,
    evidence: shouldPromoteOfficialNotes(input.evidence, official.primaryLink)
      ? promoteOfficialEvidence({
          current: input.evidence,
          article,
          primaryUrl: official.primaryLink?.url,
          needsRangeEvidence: hasIntermediateReleases(input.candidate),
        })
      : input.evidence,
  };
}

export async function fetchCandidateChangelogEvidence(input: {
  readonly candidate: ResolvedRenovateCandidate;
  readonly github: ChangelogClient;
  readonly releaseCache?: ChangelogLookupCache;
  readonly tagCache?: TagLookupCache;
  readonly fetchImpl?: Fetch;
  readonly now?: Date;
  readonly enableOfficialNotesDiscovery?: boolean;
}): Promise<ChangelogEvidence> {
  const { candidate } = input;
  const now = input.now ?? new Date();
  const checkedAt = now.toISOString();
  const repoInfoClient = bindRepoInfo(input.github);
  const registry = await resolveUpstreamRegistryInfo({
    candidate,
    now,
    ...(repoInfoClient === undefined ? {} : { github: repoInfoClient }),
    ...(input.fetchImpl === undefined ? {} : { fetchImpl: input.fetchImpl }),
  });
  const attempts: RenovateAttempt[] = [...(registry.attempts ?? [])];
  const links: RenovateLink[] = buildFallbackLinks(candidate, registry);
  const preverifiedUrls = new Set<string>();
  const verifyHttp = input.enableOfficialNotesDiscovery !== false;

  if (isDigestOnly(candidate) && candidate.ecosystem === "docker") {
    attempts.push({
      source: "digest-check",
      outcome: "skipped",
      detail: `Same-version Docker digest rebuild for ${candidate.targetVersion}; tag release notes intentionally not reused`,
      checkedAt,
    });
    const verifiedLinks = await filterAndVerifyBestLinks({
      links: dedupeRenovateLinks(links),
      preverifiedUrls,
      fetchImpl: input.fetchImpl,
      verifyHttp,
    });
    return {
      evidenceSource: "none",
      text: "",
      compareUrl: undefined,
      releaseUrls: sanitizeHttpsUrls(verifiedLinks.map((l) => l.url)),
      intermediateReleaseCount: undefined,
      complete: false,
      reason: "digest-only",
      bestLinks: verifiedLinks,
      attempts: attempts.slice(0, MAX_ATTEMPTS),
      noisyEvidence: false,
    };
  }

  let evidence: GithubEvidenceSlice | undefined;
  let officialAnnouncementText: string | undefined;
  let unresolvedReferences: readonly string[] = [];
  let failureReason: RenovateEnrichmentReason =
    registry.githubRepo === undefined
      ? "no-source-resolved"
      : "no-github-releases";

  const customSource = await fetchCustomSourceEvidence({
    candidate,
    fetchImpl: input.fetchImpl,
    checkedAt,
    attempts,
  });
  if (customSource !== undefined) {
    evidence = customSource.evidence;
    officialAnnouncementText = customSource.officialAnnouncementText;
    for (const link of customSource.links) {
      links.push(link);
      preverifiedUrls.add(link.url);
    }
  } else if (registry.githubRepo !== undefined) {
    const gh = await collectGithubRepoStep({
      github: input.github,
      repo: registry.githubRepo,
      candidate,
      releaseCache: input.releaseCache,
      tagCache: input.tagCache,
      checkedAt,
      attempts,
      links,
      preverifiedUrls,
    });
    evidence = gh.evidence;
    unresolvedReferences = gh.unresolvedReferences;
    failureReason = gh.failureReason ?? failureReason;
  }

  evidence = await tryChangelogFileStep({
    candidate,
    registry,
    github: input.github,
    fetchImpl: input.fetchImpl,
    now,
    current: evidence,
    attempts,
    links,
    preverifiedUrls,
  });
  evidence = tryRegistryEmbeddedNotes(registry, evidence, checkedAt, attempts);

  if (verifyHttp && officialAnnouncementText === undefined) {
    const official = await applyOfficialNotesStep({
      candidate,
      registry,
      evidence,
      unresolvedReferences,
      fetchImpl: input.fetchImpl,
      now,
      links,
      attempts,
      preverifiedUrls,
    });
    evidence = official.evidence;
    officialAnnouncementText = official.officialAnnouncementText;
  }

  const finalLinks = await filterAndVerifyBestLinks({
    links: dedupeRenovateLinks(links),
    preverifiedUrls,
    fetchImpl: input.fetchImpl,
    verifyHttp,
  });
  return finalizeChangelogEvidence({
    candidate,
    evidence,
    homepageUrl: registry.homepageUrl,
    officialAnnouncementText,
    failureReason,
    bestLinks: finalLinks,
    attempts: attempts.slice(0, MAX_ATTEMPTS),
  });
}

export async function mapWithBoundedConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results: R[] = [];
  let cursor = 0;
  const workerCount = Math.min(Math.max(concurrency, 1), items.length);
  const runLane = async () => {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      const item = items[idx];
      if (item !== undefined) {
        results[idx] = await worker(item, idx);
      }
    }
  };
  await Promise.all(Array.from({ length: workerCount }, () => runLane()));
  return results;
}
