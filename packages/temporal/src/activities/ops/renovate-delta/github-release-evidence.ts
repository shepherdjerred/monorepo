import type {
  CommitComparison,
  GitHubClient,
  GitHubReleaseHistory,
  GitHubReleaseNote,
} from "@shepherdjerred/ops-clients/github.ts";
import type {
  RenovateAttempt,
  RenovateEnrichmentReason,
  RenovateEvidenceSource,
  RenovateLink,
} from "@shepherdjerred/ops-model/facets.ts";
import { graphemePrefix } from "@shepherdjerred/text";
import { resolveReleaseBodies } from "./linked-release-notes.ts";
import type { UpstreamRepoIdentity } from "./registry-resolver.ts";
import {
  compareSemver,
  isVersionInDeltaWindow,
  parseSemver,
  sanitizeHttpsUrl,
  sanitizeHttpsUrls,
} from "./semver-utils.ts";
import {
  buildNewestFirstNotes,
  candidateTagVariants,
  effectiveReleaseVersion,
  filterReleasesForComponent,
  hasDisallowedBuildMetadata,
  hasIncompatibleDatePatch,
  matchDiscoveredTag,
} from "./tag-matching.ts";
import type { ResolvedRenovateCandidate } from "./version-resolver.ts";

export const MAX_EVIDENCE_CHARS = 24_000;
const MAX_COMMITS = 200;
const MAX_DIRECT_TAG_LOOKUPS = 3;

export type ChangelogLookupCache = Map<string, Promise<GitHubReleaseHistory>>;
export type TagLookupCache = Map<string, Promise<string[]>>;

export type ChangelogClient = Pick<
  GitHubClient,
  "releasesBetweenWithCoverage" | "compareCommits"
> &
  Partial<
    Pick<
      GitHubClient,
      "releaseByTag" | "matchingTags" | "rawRepoFile" | "repoInfo"
    >
  >;

export type GithubEvidenceSlice = {
  readonly evidenceSource: RenovateEvidenceSource;
  readonly text: string;
  readonly compareUrl: string | undefined;
  readonly releaseUrls: readonly string[];
  readonly intermediateReleaseCount: number | undefined;
  readonly coveredVersions?: readonly string[] | undefined;
  readonly verifiedCompareRange?: boolean | undefined;
  readonly complete: boolean;
  readonly reason: RenovateEnrichmentReason;
};

export function sameVersion(left: string, right: string): boolean {
  return left === right || compareSemver(left, right) === 0;
}

function exactCompareRefs(
  candidate: ResolvedRenovateCandidate,
  discoveredTags: readonly string[],
): { base: string[]; head: string[]; usedDiscovered: boolean } | undefined {
  const shaBase = candidate.currentDigest ?? candidate.effectiveFromVersion;
  const shaHead = candidate.targetDigest ?? candidate.targetVersion;
  if (
    shaBase !== null &&
    /^[a-f0-9]{40}$/u.test(shaBase) &&
    /^[a-f0-9]{40}$/u.test(shaHead)
  ) {
    return { base: [shaBase], head: [shaHead], usedDiscovered: false };
  }
  const from = candidate.effectiveFromVersion;
  if (from === null) return undefined;
  const discoveredBase = matchDiscoveredTag(discoveredTags, from, candidate);
  const discoveredHead = matchDiscoveredTag(
    discoveredTags,
    candidate.targetVersion,
    candidate,
  );
  return {
    base: candidateTagVariants(from, candidate, discoveredTags).slice(0, 5),
    head: candidateTagVariants(
      candidate.targetVersion,
      candidate,
      discoveredTags,
    ).slice(0, 5),
    usedDiscovered:
      discoveredBase !== undefined && discoveredHead !== undefined,
  };
}

async function tryCompareCommits(input: {
  readonly github: Pick<ChangelogClient, "compareCommits">;
  readonly repo: UpstreamRepoIdentity;
  readonly candidate: ResolvedRenovateCandidate;
  readonly discoveredTags: readonly string[];
}): Promise<
  | {
      readonly comparison: CommitComparison;
      readonly base: string;
      readonly head: string;
      readonly usedDiscovered: boolean;
    }
  | undefined
> {
  const refs = exactCompareRefs(input.candidate, input.discoveredTags);
  if (refs === undefined) return undefined;
  for (const base of refs.base) {
    for (const head of refs.head) {
      if (base === head) continue;
      try {
        const comparison = await input.github.compareCommits({
          ...input.repo,
          base,
          head,
        });
        return { comparison, base, head, usedDiscovered: refs.usedDiscovered };
      } catch {
        // Try alternate tag naming variants.
      }
    }
  }
  return undefined;
}

type ReleaseExtraction = {
  readonly evidence: GithubEvidenceSlice | undefined;
  readonly links: RenovateLink[];
  readonly unresolvedReferences?: readonly string[];
  readonly failureReason?: RenovateEnrichmentReason;
};

function missingReleaseNotesReason(
  historyCount: number,
  windowCount: number,
  truncated: boolean,
): RenovateEnrichmentReason {
  if (truncated) return "truncated";
  if (windowCount > 0) return "notes-empty";
  return historyCount === 0 ? "no-github-releases" : "tag-format-unmatched";
}

async function extractReleasesWindow(input: {
  readonly history: GitHubReleaseHistory;
  readonly candidate: ResolvedRenovateCandidate;
  readonly directTarget: GitHubReleaseNote | undefined;
  readonly repo: UpstreamRepoIdentity;
  readonly github: ChangelogClient;
}): Promise<ReleaseExtraction> {
  const { history, candidate, directTarget, repo, github } = input;
  const { effectiveFromVersion, targetVersion } = candidate;
  const combined =
    directTarget === undefined ||
    history.releases.some((r) => r.tagName === directTarget.tagName)
      ? history.releases
      : [directTarget, ...history.releases];
  const scoped = filterReleasesForComponent(combined, candidate, targetVersion);
  const allowPrerelease = parseSemver(targetVersion)?.prerelease !== undefined;
  const inWindow = scoped
    .filter((release) => {
      const releaseVer = effectiveReleaseVersion(release, targetVersion);
      return (
        (allowPrerelease || !release.prerelease) &&
        !hasDisallowedBuildMetadata(release.tagName, targetVersion) &&
        !hasIncompatibleDatePatch(releaseVer, targetVersion) &&
        isVersionInDeltaWindow({
          candidateTag: releaseVer,
          effectiveFromVersion,
          targetVersion,
        })
      );
    })
    .toSorted(
      (left, right) =>
        compareSemver(
          effectiveReleaseVersion(left, targetVersion),
          effectiveReleaseVersion(right, targetVersion),
        ) ?? 0,
    );
  const { withNotes, changelogs, unresolvedReferences } =
    await resolveReleaseBodies(inWindow, github, repo, targetVersion);
  const { text, truncated, includedReleaseCount } = buildNewestFirstNotes(
    withNotes,
    MAX_EVIDENCE_CHARS,
  );
  if (includedReleaseCount === 0) {
    return {
      evidence: undefined,
      links: [],
      unresolvedReferences,
      failureReason: missingReleaseNotesReason(
        history.releases.length,
        inWindow.length,
        truncated,
      ),
    };
  }
  const targetIncluded = withNotes.some((release) =>
    sameVersion(effectiveReleaseVersion(release, targetVersion), targetVersion),
  );
  const lowerCovered =
    effectiveFromVersion === null ||
    history.complete ||
    scoped.some(
      (release) =>
        (compareSemver(
          effectiveReleaseVersion(release, targetVersion),
          effectiveFromVersion,
        ) ?? Infinity) <= 0,
    );
  const complete =
    targetIncluded && lowerCovered && includedReleaseCount === inWindow.length;
  // Range coverage and evidence-budget clipping are independent.
  const reason: RenovateEnrichmentReason = truncated
    ? "truncated"
    : complete
      ? "notes-found"
      : withNotes.length < inWindow.length
        ? "notes-empty"
        : "tag-format-unmatched";
  const newestNotes = withNotes.toReversed();
  const links: RenovateLink[] = newestNotes.flatMap((release) => {
    const source = changelogs.get(release.tagName);
    return source === undefined
      ? []
      : [
          {
            kind: "changelog",
            label: `${release.tagName} changelog`,
            url: source.href,
          },
        ];
  });
  const inlineNotes = newestNotes.filter(
    (release) => !changelogs.has(release.tagName),
  );
  links.push(
    ...inlineNotes.slice(0, 2).flatMap((release): RenovateLink[] => {
      const safe = sanitizeHttpsUrl(release.url);
      if (safe === undefined) return [];
      const effVer = effectiveReleaseVersion(release, targetVersion);
      const label =
        effVer === release.tagName
          ? `${release.tagName} release`
          : `${release.tagName} (${effVer}) release`;
      return [{ kind: "release", label, url: safe }];
    }),
  );
  if (withNotes.length > 2) {
    links.push({
      kind: "changelog",
      label: `All ${repo.name} releases`,
      url: `https://github.com/${repo.owner}/${repo.name}/releases`,
    });
  }
  return {
    evidence: {
      evidenceSource: "github-releases",
      text,
      compareUrl: undefined,
      releaseUrls: sanitizeHttpsUrls(
        withNotes.flatMap((release) => {
          const source = changelogs.get(release.tagName);
          return source === undefined
            ? [release.url]
            : [release.url, source.href];
        }),
      ),
      intermediateReleaseCount: inWindow.length,
      coveredVersions: withNotes.map((release) =>
        effectiveReleaseVersion(release, targetVersion),
      ),
      complete,
      reason,
    },
    links,
    unresolvedReferences,
  };
}

async function tryDirectTargetRelease(input: {
  readonly github: ChangelogClient;
  readonly repo: UpstreamRepoIdentity;
  readonly candidate: ResolvedRenovateCandidate;
  readonly history: GitHubReleaseHistory;
}): Promise<GitHubReleaseNote | undefined> {
  if (input.github.releaseByTag === undefined) return undefined;
  const scoped = filterReleasesForComponent(
    input.history.releases,
    input.candidate,
    input.candidate.targetVersion,
  );
  if (
    scoped.some((release) =>
      sameVersion(
        effectiveReleaseVersion(release, input.candidate.targetVersion),
        input.candidate.targetVersion,
      ),
    )
  ) {
    return undefined;
  }
  const variants = candidateTagVariants(
    input.candidate.targetVersion,
    input.candidate,
  ).slice(0, MAX_DIRECT_TAG_LOOKUPS);
  for (const tag of variants) {
    try {
      const found = await input.github.releaseByTag({ ...input.repo, tag });
      if (found !== undefined) return found;
    } catch {
      // Try next candidate tag variant.
    }
  }
  return undefined;
}

async function fetchGithubTags(input: {
  readonly github: ChangelogClient;
  readonly repo: UpstreamRepoIdentity;
  readonly tagCache: TagLookupCache | undefined;
}): Promise<string[]> {
  if (input.github.matchingTags === undefined) return [];
  const key = `${input.repo.owner}/${input.repo.name}`.toLowerCase();
  const promise =
    input.tagCache?.get(key) ??
    input.github.matchingTags({ ...input.repo, maxTags: 200 });
  input.tagCache?.set(key, promise);
  try {
    return await promise;
  } catch {
    return [];
  }
}

export async function fetchGithubReleasesStep(input: {
  readonly github: ChangelogClient;
  readonly repo: UpstreamRepoIdentity;
  readonly candidate: ResolvedRenovateCandidate;
  readonly releaseCache: ChangelogLookupCache | undefined;
  readonly checkedAt: string;
  readonly attempts: RenovateAttempt[];
}): Promise<ReleaseExtraction> {
  const key = `${input.repo.owner}/${input.repo.name}`.toLowerCase();
  const repoUrl = `https://github.com/${input.repo.owner}/${input.repo.name}/releases`;
  const historyPromise =
    input.releaseCache?.get(key) ??
    input.github.releasesBetweenWithCoverage({
      ...input.repo,
      maxPages: 15,
      pageSize: 20,
    });
  input.releaseCache?.set(key, historyPromise);
  try {
    const history = await historyPromise;
    const directTarget = await tryDirectTargetRelease({
      github: input.github,
      repo: input.repo,
      candidate: input.candidate,
      history,
    });
    const extracted = await extractReleasesWindow({
      history,
      candidate: input.candidate,
      directTarget,
      repo: input.repo,
      github: input.github,
    });
    const salvage =
      history.failedAtPage === undefined
        ? ""
        : ` (salvaged before page ${String(history.failedAtPage)} error)`;
    const rangeLabel =
      input.candidate.effectiveFromVersion === null
        ? input.candidate.targetVersion
        : `${input.candidate.effectiveFromVersion} → ${input.candidate.targetVersion}`;
    input.attempts.push({
      source: "github-releases",
      url: repoUrl,
      outcome:
        extracted.evidence === undefined
          ? "miss"
          : extracted.evidence.complete
            ? "hit"
            : "partial",
      detail:
        extracted.evidence === undefined
          ? `No matching release notes in ${String(history.releases.length)} releases (${extracted.failureReason ?? "miss"})${salvage}`
          : `Matched ${String(extracted.evidence.intermediateReleaseCount ?? 1)} release(s) across ${rangeLabel}${salvage}`,
      checkedAt: input.checkedAt,
    });
    return extracted;
  } catch (error: unknown) {
    input.attempts.push({
      source: "github-releases",
      url: repoUrl,
      outcome: "error",
      detail:
        `GitHub Releases fetch failed: ${error instanceof Error ? error.message : String(error)}`.slice(
          0,
          240,
        ),
      checkedAt: input.checkedAt,
    });
    return { evidence: undefined, links: [], failureReason: "fetch-failed" };
  }
}

export async function fetchGithubCompareStep(input: {
  readonly github: ChangelogClient;
  readonly repo: UpstreamRepoIdentity;
  readonly candidate: ResolvedRenovateCandidate;
  readonly tagCache: TagLookupCache | undefined;
  readonly releases: GithubEvidenceSlice | undefined;
  readonly checkedAt: string;
  readonly attempts: RenovateAttempt[];
  readonly links: RenovateLink[];
}): Promise<GithubEvidenceSlice | undefined> {
  const discoveredTags = await fetchGithubTags({
    github: input.github,
    repo: input.repo,
    tagCache: input.tagCache,
  });
  const compare = await tryCompareCommits({
    github: input.github,
    repo: input.repo,
    candidate: input.candidate,
    discoveredTags,
  });
  if (compare === undefined || compare.comparison.commits.length === 0) {
    input.attempts.push({
      source: discoveredTags.length > 0 ? "github-tags" : "github-compare",
      outcome: "miss",
      detail:
        discoveredTags.length > 0
          ? `Checked ${String(discoveredTags.length)} GitHub tags; no non-empty commit comparison found`
          : "No matching base/head tags for GitHub commit comparison",
      checkedAt: input.checkedAt,
    });
    return input.releases;
  }
  const compareUrl = sanitizeHttpsUrl(compare.comparison.htmlUrl);
  if (compareUrl !== undefined) {
    input.links.push({
      kind: "compare",
      label: `Compare ${compare.base}…${compare.head}`,
      url: compareUrl,
    });
  }
  const commits = compare.comparison.commits
    .slice(0, MAX_COMMITS)
    .map((commit) => `- ${commit.headline}`);
  const raw = [input.releases?.text, commits.join("\n")]
    .filter(Boolean)
    .join("\n\n");
  const complete =
    compare.comparison.commits.length === compare.comparison.aheadBy &&
    compare.comparison.aheadBy <= MAX_COMMITS &&
    raw.length <= MAX_EVIDENCE_CHARS;
  const source: RenovateEvidenceSource = compare.usedDiscovered
    ? "github-tags"
    : "github-compare";
  input.attempts.push({
    source,
    ...(compareUrl === undefined ? {} : { url: compareUrl }),
    outcome: complete ? "hit" : "partial",
    detail: `Compared ${compare.base}…${compare.head} (${String(compare.comparison.commits.length)}/${String(compare.comparison.aheadBy)} commits)`,
    checkedAt: input.checkedAt,
  });
  return {
    evidenceSource: source,
    text: graphemePrefix(raw, MAX_EVIDENCE_CHARS),
    compareUrl,
    releaseUrls: input.releases?.releaseUrls ?? [],
    intermediateReleaseCount: input.releases?.intermediateReleaseCount,
    complete,
    verifiedCompareRange: complete,
    reason:
      complete && input.releases?.reason !== "truncated"
        ? "notes-found"
        : "truncated",
  };
}
