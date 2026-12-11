import type { GitHubClient } from "@shepherdjerred/ops-clients/github.ts";
import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";
import type {
  RenovateAttempt,
  RenovateEnrichmentReason,
  RenovateEvidenceSource,
  RenovateLink,
} from "@shepherdjerred/ops-model/facets.ts";
import { graphemePrefix } from "@shepherdjerred/text";
import { fetchChangelogFileEvidence } from "./changelog-file-fetcher.ts";
import {
  fetchGithubCompareStep,
  fetchGithubReleasesStep,
  MAX_EVIDENCE_CHARS,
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

export type ChangelogEvidence = {
  readonly evidenceSource: RenovateEvidenceSource;
  readonly text: string;
  readonly officialAnnouncementText?: string | undefined;
  readonly compareUrl: string | undefined;
  readonly releaseUrls: readonly string[];
  readonly intermediateReleaseCount: number | undefined;
  readonly complete?: boolean;
  readonly reason?: RenovateEnrichmentReason | undefined;
  readonly bestLinks?: readonly RenovateLink[] | undefined;
  readonly attempts?: readonly RenovateAttempt[] | undefined;
  readonly noisyEvidence?: boolean | undefined;
};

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
  return [...byKey.values()]
    .toSorted(
      (left, right) =>
        Number(right.primary === true) - Number(left.primary === true) ||
        LINK_ORDER[left.kind] - LINK_ORDER[right.kind],
    )
    .slice(0, MAX_LINKS);
}

function isDigestOnly(candidate: ResolvedRenovateCandidate): boolean {
  return (
    candidate.currentDigest !== candidate.targetDigest &&
    candidate.effectiveFromVersion !== null &&
    sameVersion(candidate.effectiveFromVersion, candidate.targetVersion)
  );
}

function buildFallbackLinks(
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
    complete: found.complete,
    reason,
  };
}

function tryRegistryEmbeddedNotes(
  registry: ResolvedRegistryInfo,
  current: GithubEvidenceSlice | undefined,
  checkedAt: string,
  attempts: RenovateAttempt[],
): GithubEvidenceSlice | undefined {
  if (
    current !== undefined ||
    registry.embeddedNotes === undefined ||
    registry.embeddedNotes.trim() === ""
  ) {
    return current;
  }
  attempts.push({
    source: "registry-metadata",
    ...(registry.registryUrl === undefined
      ? {}
      : { url: registry.registryUrl }),
    outcome: "hit",
    detail: "Extracted release notes from registry package metadata",
    checkedAt,
  });
  return {
    evidenceSource: "registry-metadata",
    text: graphemePrefix(registry.embeddedNotes.trim(), MAX_EVIDENCE_CHARS),
    compareUrl: undefined,
    releaseUrls: sanitizeHttpsUrls(
      registry.registryUrl === undefined ? [] : [registry.registryUrl],
    ),
    intermediateReleaseCount: 1,
    complete: true,
    reason: "notes-found",
  };
}

function promoteOfficialEvidence(input: {
  readonly current: GithubEvidenceSlice | undefined;
  readonly article: string;
  readonly primaryUrl: string | undefined;
}): GithubEvidenceSlice {
  const { current, article, primaryUrl } = input;
  const existingText = current?.text ?? "";
  return {
    evidenceSource: "official-announcement",
    text: existingText === "" ? article : existingText,
    compareUrl: current?.compareUrl,
    releaseUrls: sanitizeHttpsUrls([
      ...(primaryUrl === undefined ? [] : [primaryUrl]),
      ...(current?.releaseUrls ?? []),
    ]),
    intermediateReleaseCount: current?.intermediateReleaseCount ?? 1,
    complete: true,
    reason: current?.reason === "truncated" ? "truncated" : "notes-found",
  };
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
  }
  input.links.push(...official.extraLinks);
  const article = official.articleText?.trim();
  if (article === undefined || article === "") {
    return { evidence: input.evidence, officialAnnouncementText: undefined };
  }
  const promote =
    input.evidence === undefined ||
    !input.evidence.complete ||
    official.primaryLink?.kind === "announcement" ||
    isNoisyReleaseBody(input.evidence.text);
  return {
    officialAnnouncementText: article,
    evidence: promote
      ? promoteOfficialEvidence({
          current: input.evidence,
          article,
          primaryUrl: official.primaryLink?.url,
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

  if (isDigestOnly(candidate) && candidate.ecosystem === "docker") {
    attempts.push({
      source: "digest-check",
      outcome: "skipped",
      detail: `Same-version Docker digest rebuild for ${candidate.targetVersion}; tag release notes intentionally not reused`,
      checkedAt,
    });
    return {
      evidenceSource: "none",
      text: "",
      compareUrl: undefined,
      releaseUrls: sanitizeHttpsUrls(links.map((l) => l.url)),
      intermediateReleaseCount: undefined,
      complete: false,
      reason: "digest-only",
      bestLinks: dedupeRenovateLinks(links),
      attempts: attempts.slice(0, MAX_ATTEMPTS),
      noisyEvidence: false,
    };
  }

  let evidence: GithubEvidenceSlice | undefined;
  let unresolvedReferences: readonly string[] = [];
  let failureReason: RenovateEnrichmentReason =
    registry.githubRepo === undefined
      ? "no-source-resolved"
      : "no-github-releases";

  if (registry.githubRepo !== undefined) {
    const releaseStep = await fetchGithubReleasesStep({
      github: input.github,
      repo: registry.githubRepo,
      candidate,
      releaseCache: input.releaseCache,
      checkedAt,
      attempts,
    });
    links.push(...releaseStep.links);
    evidence = releaseStep.evidence;
    unresolvedReferences = releaseStep.unresolvedReferences ?? [];
    if (releaseStep.failureReason !== undefined) {
      failureReason = releaseStep.failureReason;
    }
    if (evidence?.complete !== true) {
      evidence = await fetchGithubCompareStep({
        github: input.github,
        repo: registry.githubRepo,
        candidate,
        tagCache: input.tagCache,
        releases: evidence,
        checkedAt,
        attempts,
        links,
      });
    }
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
  });
  evidence = tryRegistryEmbeddedNotes(registry, evidence, checkedAt, attempts);

  let officialAnnouncementText: string | undefined;
  if (input.enableOfficialNotesDiscovery !== false) {
    const official = await applyOfficialNotesStep({
      candidate,
      registry,
      evidence,
      unresolvedReferences,
      fetchImpl: input.fetchImpl,
      now,
      links,
      attempts,
    });
    evidence = official.evidence;
    officialAnnouncementText = official.officialAnnouncementText;
  }

  const finalLinks = dedupeRenovateLinks(links);
  const finalAttempts = attempts.slice(0, MAX_ATTEMPTS);
  if (evidence === undefined) {
    const fallbackUrls = [
      candidate.changelogUrl,
      candidate.sourceUrl,
      registry.homepageUrl,
      ...finalLinks.map((l) => l.url),
    ].flatMap((url) => (url === undefined ? [] : [url]));
    return {
      evidenceSource: "none",
      text: "",
      compareUrl: undefined,
      releaseUrls: sanitizeHttpsUrls(fallbackUrls),
      intermediateReleaseCount: undefined,
      complete: false,
      reason: failureReason,
      bestLinks: finalLinks,
      attempts: finalAttempts,
      noisyEvidence: false,
    };
  }

  const noisyEvidence =
    officialAnnouncementText === undefined &&
    (evidence.evidenceSource === "github-releases" ||
      evidence.evidenceSource === "github-compare" ||
      evidence.evidenceSource === "github-tags") &&
    isNoisyReleaseBody(evidence.text);

  return {
    ...evidence,
    ...(officialAnnouncementText === undefined
      ? {}
      : { officialAnnouncementText }),
    bestLinks: finalLinks,
    attempts: finalAttempts,
    noisyEvidence,
  };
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
