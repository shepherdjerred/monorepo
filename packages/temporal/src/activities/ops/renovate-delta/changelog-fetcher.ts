import type {
  CommitComparison,
  GitHubClient,
  GitHubReleaseHistory,
} from "@shepherdjerred/ops-clients/github.ts";
import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";
import type { RenovateEvidenceSource } from "@shepherdjerred/ops-model/facets.ts";
import { graphemePrefix } from "@shepherdjerred/text";
import {
  resolveUpstreamRegistryInfo,
  type UpstreamRepoIdentity,
} from "./registry-resolver.ts";
import {
  compareSemver,
  isVersionInDeltaWindow,
  normalizeVersionString,
  parseSemver,
  sanitizeHttpsUrl,
  sanitizeHttpsUrls,
} from "./semver-utils.ts";
import type { ResolvedRenovateCandidate } from "./version-resolver.ts";

export const MAX_CACHE_MISSES_PER_RUN = 30;
export const CHANGELOG_CONCURRENCY = 4;
const MAX_EVIDENCE_CHARS = 6000;
const MAX_COMMITS = 40;

export type ChangelogEvidence = {
  readonly evidenceSource: RenovateEvidenceSource;
  readonly text: string;
  readonly compareUrl: string | undefined;
  readonly releaseUrls: readonly string[];
  readonly intermediateReleaseCount: number | undefined;
  readonly complete?: boolean;
};

export type ChangelogLookupCache = Map<string, Promise<GitHubReleaseHistory>>;
type ChangelogClient = Pick<
  GitHubClient,
  "releasesBetweenWithCoverage" | "compareCommits"
>;

function tagVariants(version: string): string[] {
  const raw = version.trim();
  const normalized = normalizeVersionString(raw);
  return normalized === null || parseSemver(raw) === undefined
    ? [raw]
    : [...new Set([raw, "v" + normalized, normalized])];
}

function exactCompareRefs(candidate: ResolvedRenovateCandidate) {
  if (
    candidate.ecosystem === "git-refs" ||
    candidate.ecosystem === "github-tags"
  ) {
    const base = candidate.currentDigest ?? candidate.effectiveFromVersion;
    const head = candidate.targetDigest ?? candidate.targetVersion;
    if (
      base !== null &&
      /^[a-f0-9]{40}$/u.test(base) &&
      /^[a-f0-9]{40}$/u.test(head)
    ) {
      return { base: [base], head: [head] };
    }
  }
  const base = candidate.effectiveFromVersion;
  return base === null
    ? undefined
    : {
        base: tagVariants(base),
        head: tagVariants(candidate.targetVersion),
      };
}

async function tryCompareCommits(
  github: Pick<ChangelogClient, "compareCommits">,
  repo: UpstreamRepoIdentity,
  candidate: ResolvedRenovateCandidate,
): Promise<CommitComparison | undefined> {
  const refs = exactCompareRefs(candidate);
  if (refs === undefined) return undefined;
  for (const base of refs.base) {
    for (const head of refs.head) {
      if (base === head) continue;
      try {
        return await github.compareCommits({ ...repo, base, head });
      } catch {
        // Some upstreams use unprefixed tags, while others prefix them with v.
      }
    }
  }
  return undefined;
}

function sameVersion(left: string, right: string): boolean {
  return left === right || compareSemver(left, right) === 0;
}

function releaseEvidence(
  history: GitHubReleaseHistory,
  candidate: ResolvedRenovateCandidate,
): ChangelogEvidence | undefined {
  const { effectiveFromVersion, targetVersion, lookupName } = candidate;
  const namedTags =
    lookupName === undefined
      ? []
      : history.releases.filter((release) =>
          release.tagName.startsWith(lookupName + "@"),
        );
  const releases =
    namedTags.length === 0
      ? history.releases.filter((release) => !release.tagName.includes("@"))
      : namedTags;
  const allowPrerelease = parseSemver(targetVersion)?.prerelease !== undefined;
  const inWindow = releases
    .filter(
      (release) =>
        (allowPrerelease || !release.prerelease) &&
        isVersionInDeltaWindow({
          candidateTag: release.tagName,
          effectiveFromVersion,
          targetVersion,
        }),
    )
    .toSorted((left, right) => compareSemver(left.tagName, right.tagName) ?? 0);
  const withNotes = inWindow.filter((release) => release.body.trim() !== "");
  if (withNotes.length === 0) return undefined;
  const raw = withNotes
    .map((release) => "### " + release.tagName + "\n" + release.body.trim())
    .join("\n\n");
  const rangeCovered =
    effectiveFromVersion !== null &&
    compareSemver(targetVersion, effectiveFromVersion) !== undefined &&
    (history.complete ||
      releases.some(
        (release) =>
          (compareSemver(release.tagName, effectiveFromVersion) ?? Infinity) <=
          0,
      ));
  return {
    evidenceSource: "github-releases",
    text: graphemePrefix(raw, MAX_EVIDENCE_CHARS),
    compareUrl: undefined,
    releaseUrls: sanitizeHttpsUrls(withNotes.map((release) => release.url)),
    intermediateReleaseCount: inWindow.length,
    complete:
      rangeCovered &&
      raw.length <= MAX_EVIDENCE_CHARS &&
      withNotes.length === inWindow.length &&
      withNotes.some((release) => sameVersion(release.tagName, targetVersion)),
  };
}

async function tryFetchGithubReleases(
  github: Pick<ChangelogClient, "releasesBetweenWithCoverage">,
  repo: UpstreamRepoIdentity,
  candidate: ResolvedRenovateCandidate,
  releaseCache: ChangelogLookupCache | undefined,
): Promise<ChangelogEvidence | undefined> {
  const key = (repo.owner + "/" + repo.name).toLowerCase();
  const history =
    releaseCache?.get(key) ??
    github.releasesBetweenWithCoverage({
      ...repo,
      maxPages: 15,
      pageSize: 20,
    });
  releaseCache?.set(key, history);
  try {
    return releaseEvidence(await history, candidate);
  } catch {
    return undefined;
  }
}

async function tryFetchGithubEvidence(
  github: ChangelogClient,
  repo: UpstreamRepoIdentity,
  candidate: ResolvedRenovateCandidate,
  releaseCache: ChangelogLookupCache | undefined,
): Promise<ChangelogEvidence | undefined> {
  const digestOnly =
    candidate.currentDigest !== candidate.targetDigest &&
    candidate.effectiveFromVersion !== null &&
    sameVersion(candidate.effectiveFromVersion, candidate.targetVersion);
  if (digestOnly && candidate.ecosystem === "docker") return undefined;
  const releases = digestOnly
    ? undefined
    : await tryFetchGithubReleases(github, repo, candidate, releaseCache);
  if (releases?.complete === true) return releases;
  const comparison = await tryCompareCommits(github, repo, candidate);
  if (comparison === undefined || comparison.commits.length === 0)
    return releases;
  const commits = comparison.commits
    .slice(0, MAX_COMMITS)
    .map((commit) => "- " + commit.headline);
  const raw = [releases?.text, commits.join("\n")].filter(Boolean).join("\n\n");
  return {
    evidenceSource: releases?.evidenceSource ?? "github-compare",
    text: graphemePrefix(raw, MAX_EVIDENCE_CHARS),
    compareUrl: sanitizeHttpsUrl(comparison.htmlUrl),
    releaseUrls: releases?.releaseUrls ?? [],
    intermediateReleaseCount: undefined,
    complete:
      comparison.commits.length === comparison.aheadBy &&
      comparison.aheadBy <= MAX_COMMITS &&
      raw.length <= MAX_EVIDENCE_CHARS,
  };
}

export async function fetchCandidateChangelogEvidence(input: {
  readonly candidate: ResolvedRenovateCandidate;
  readonly github: ChangelogClient;
  readonly releaseCache?: ChangelogLookupCache;
  readonly fetchImpl?: Fetch;
}): Promise<ChangelogEvidence> {
  const { candidate } = input;
  const registry = await resolveUpstreamRegistryInfo({
    candidate,
    ...(input.fetchImpl === undefined ? {} : { fetchImpl: input.fetchImpl }),
  });
  const evidence =
    registry.githubRepo === undefined
      ? undefined
      : await tryFetchGithubEvidence(
          input.github,
          registry.githubRepo,
          candidate,
          input.releaseCache,
        );
  return (
    evidence ?? {
      evidenceSource: "none",
      text: "",
      compareUrl: undefined,
      releaseUrls: sanitizeHttpsUrls(
        [
          candidate.changelogUrl,
          candidate.sourceUrl,
          registry.homepageUrl,
        ].filter((url) => url !== undefined),
      ),
      intermediateReleaseCount: undefined,
      complete: false,
    }
  );
}

export async function mapWithBoundedConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) {
    return [];
  }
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
