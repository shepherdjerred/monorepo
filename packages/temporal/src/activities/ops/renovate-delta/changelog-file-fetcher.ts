import type { GitHubClient } from "@shepherdjerred/ops-clients/github.ts";
import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";
import type {
  RenovateAttempt,
  RenovateAttemptOutcome,
} from "@shepherdjerred/ops-model/facets.ts";
import {
  packSectionsWithinLimit,
  parseChangelogSections,
  parseGithubDotComBlob,
  parseRawGithubBlob,
  sameVersion,
} from "./changelog-window-helpers.ts";
import {
  extractReadableBody,
  fetchPublicHttpsText,
  sanitizePublicHttpsUrl,
} from "./http-safety.ts";
import type { UpstreamRepoIdentity } from "./registry-resolver.ts";
import {
  compareSemver,
  isVersionInDeltaWindow,
  normalizeVersionString,
  parseSemver,
} from "./semver-utils.ts";
import type { ResolvedRenovateCandidate } from "./version-resolver.ts";

const DEFAULT_MAX_CHANGELOG_CHARS = 24_000;
const RAW_CHANGELOG_MAX_BYTES = 2 * 1024 * 1024;
const ROOT_CHANGELOG_PATHS = [
  "CHANGELOG.md",
  "CHANGELOG.rst",
  "CHANGES.md",
  "HISTORY.md",
] as const;

export type GithubBlobTarget = {
  readonly owner: string;
  readonly name: string;
  readonly ref: string;
  readonly path: string;
};

export type ChangelogWindowResult = {
  readonly text: string;
  readonly matchedVersions: string[];
  readonly complete: boolean;
  readonly truncated: boolean;
};

export type ChangelogFileEvidence = {
  readonly text: string;
  readonly url: string;
  readonly label: string;
  readonly complete: boolean;
  readonly truncated: boolean;
  readonly matchedVersions: string[];
  readonly attempts: RenovateAttempt[];
};

type AttemptEntry = {
  readonly source: string;
  readonly outcome: RenovateAttemptOutcome;
  readonly detail: string;
  readonly url?: string | undefined;
};

/**
 * Parse a GitHub `blob` or `raw.githubusercontent.com` URL into repository file coordinates.
 */
export function parseGithubBlobUrl(
  rawUrl: string,
): GithubBlobTarget | undefined {
  const safe = sanitizePublicHttpsUrl(rawUrl);
  if (safe === undefined) return undefined;
  const url = new URL(safe);
  const host = url.hostname.toLowerCase();
  const segments = url.pathname.split("/").filter(Boolean);
  if (host === "github.com") return parseGithubDotComBlob(segments);
  if (host === "raw.githubusercontent.com") return parseRawGithubBlob(segments);
  return undefined;
}

/**
 * Extract markdown changelog sections in `(effectiveFromVersion, targetVersion]`
 * newest-first, prioritizing the target version within the evidence budget.
 * Complete coverage requires a body excerpt from each matching version.
 */
export function extractChangelogWindow(input: {
  readonly markdown: string;
  readonly effectiveFromVersion: string | null;
  readonly targetVersion: string;
  readonly maxChars?: number;
}): ChangelogWindowResult | undefined {
  const maxChars = input.maxChars ?? DEFAULT_MAX_CHANGELOG_CHARS;
  const allowPrerelease =
    parseSemver(input.targetVersion)?.prerelease !== undefined;
  const allSections = parseChangelogSections(input.markdown);

  const inWindow = allSections
    .filter(
      (section) =>
        (allowPrerelease ||
          parseSemver(section.version)?.prerelease === undefined) &&
        isVersionInDeltaWindow({
          candidateTag: section.version,
          effectiveFromVersion: input.effectiveFromVersion,
          targetVersion: input.targetVersion,
        }),
    )
    .toSorted((left, right) => compareSemver(right.version, left.version) ?? 0);

  const deduped: {
    readonly version: string;
    readonly block: string;
    readonly bodyStart: number;
  }[] = [];
  const expectedVersions = new Set<string>();
  const seenVersions = new Set<string>();
  for (const section of inWindow) {
    const key = normalizeVersionString(section.version) ?? section.version;
    expectedVersions.add(key);
    if (seenVersions.has(key)) continue;
    const body = section.lines.join("\n").trim();
    if (body === "") continue;
    seenVersions.add(key);
    deduped.push({
      version: section.version,
      block: `${section.heading}\n${body}`,
      bodyStart: section.heading.length + 1,
    });
  }
  if (deduped.length === 0) return undefined;

  const packed = packSectionsWithinLimit(deduped, maxChars);
  if (packed.matchedVersions.length === 0) return undefined;
  const hasTarget = packed.matchedVersions.some((ver) =>
    sameVersion(ver, input.targetVersion),
  );
  const rangeCovered =
    input.effectiveFromVersion === null ||
    allSections.some(
      (section) =>
        (compareSemver(section.version, input.effectiveFromVersion ?? "") ??
          Infinity) <= 0,
    );
  return {
    ...packed,
    complete:
      hasTarget &&
      rangeCovered &&
      packed.matchedVersions.length === expectedVersions.size,
  };
}

function recordAttempt(
  attempts: RenovateAttempt[],
  checkedAt: string,
  entry: AttemptEntry,
): void {
  const safeUrl = sanitizePublicHttpsUrl(entry.url);
  attempts.push({
    source: entry.source.slice(0, 40),
    ...(safeUrl === undefined ? {} : { url: safeUrl }),
    outcome: entry.outcome,
    detail: entry.detail.slice(0, 240),
    checkedAt,
  });
}

async function fetchChangelogText(input: {
  readonly safeUrl: string;
  readonly blob: GithubBlobTarget | undefined;
  readonly github?: Pick<GitHubClient, "rawRepoFile"> | undefined;
  readonly fetchImpl?: Fetch | undefined;
  readonly checkedAt: string;
  readonly attempts: RenovateAttempt[];
}): Promise<string | undefined> {
  if (input.blob !== undefined && input.github !== undefined) {
    try {
      const text = await input.github.rawRepoFile({
        ...input.blob,
        maxBytes: RAW_CHANGELOG_MAX_BYTES,
      });
      if (text === undefined) {
        recordAttempt(input.attempts, input.checkedAt, {
          source: "changelog-url",
          outcome: "miss",
          detail: "GitHub changelog blob not found",
          url: input.safeUrl,
        });
      }
      return text;
    } catch (error: unknown) {
      recordAttempt(input.attempts, input.checkedAt, {
        source: "changelog-url",
        outcome: "error",
        detail: error instanceof Error ? error.message : String(error),
        url: input.safeUrl,
      });
      return undefined;
    }
  }
  const res = await fetchPublicHttpsText({
    url: input.safeUrl,
    maxBytes: RAW_CHANGELOG_MAX_BYTES,
    ...(input.fetchImpl === undefined ? {} : { fetchImpl: input.fetchImpl }),
  });
  if (!res.ok) {
    recordAttempt(input.attempts, input.checkedAt, {
      source: "changelog-url",
      outcome: res.status === 404 ? "miss" : "error",
      detail: res.reason,
      url: input.safeUrl,
    });
    return undefined;
  }
  return extractReadableBody(res.text, res.contentType);
}

async function tryDirectChangelogUrl(input: {
  readonly changelogUrl: string;
  readonly candidate: ResolvedRenovateCandidate;
  readonly github?: Pick<GitHubClient, "rawRepoFile"> | undefined;
  readonly fetchImpl?: Fetch | undefined;
  readonly checkedAt: string;
  readonly attempts: RenovateAttempt[];
}): Promise<{
  readonly evidence?: ChangelogFileEvidence | undefined;
  readonly triedRepoPath?: string | undefined;
}> {
  const safeUrl = sanitizePublicHttpsUrl(input.changelogUrl);
  if (safeUrl === undefined) return {};
  const blob = parseGithubBlobUrl(safeUrl);
  const triedRepoPath =
    blob !== undefined && input.github !== undefined
      ? `${blob.owner}/${blob.name}/${blob.path}`.toLowerCase()
      : undefined;
  const content = await fetchChangelogText({
    safeUrl,
    blob,
    github: input.github,
    fetchImpl: input.fetchImpl,
    checkedAt: input.checkedAt,
    attempts: input.attempts,
  });
  if (content === undefined) return { triedRepoPath };
  const window = extractChangelogWindow({
    markdown: content,
    effectiveFromVersion: input.candidate.effectiveFromVersion,
    targetVersion: input.candidate.targetVersion,
  });
  if (window === undefined) {
    recordAttempt(input.attempts, input.checkedAt, {
      source: "changelog-url",
      outcome: "miss",
      detail: "Fetched changelog URL but no matching version window found",
      url: safeUrl,
    });
    return { triedRepoPath };
  }
  recordAttempt(input.attempts, input.checkedAt, {
    source: "changelog-url",
    outcome: window.complete ? "hit" : "partial",
    detail: `Extracted ${String(window.matchedVersions.length)} changelog section(s)`,
    url: safeUrl,
  });
  return {
    triedRepoPath,
    evidence: {
      ...window,
      url: safeUrl,
      label: blob?.path ?? "Changelog",
      attempts: input.attempts,
    },
  };
}

async function probeSingleRepoFile(input: {
  readonly candidate: ResolvedRenovateCandidate;
  readonly githubRepo: UpstreamRepoIdentity;
  readonly github: Pick<GitHubClient, "rawRepoFile">;
  readonly path: string;
  readonly defaultBranch?: string | undefined;
  readonly checkedAt: string;
  readonly attempts: RenovateAttempt[];
}): Promise<ChangelogFileEvidence | undefined> {
  const ref = input.defaultBranch ?? "HEAD";
  const blobUrl = `https://github.com/${input.githubRepo.owner}/${input.githubRepo.name}/blob/${encodeURIComponent(ref)}/${input.path}`;
  let content: string | undefined;
  try {
    content = await input.github.rawRepoFile({
      owner: input.githubRepo.owner,
      name: input.githubRepo.name,
      path: input.path,
      maxBytes: RAW_CHANGELOG_MAX_BYTES,
      ...(input.defaultBranch === undefined
        ? {}
        : { ref: input.defaultBranch }),
    });
  } catch (error: unknown) {
    recordAttempt(input.attempts, input.checkedAt, {
      source: "changelog-file",
      outcome: "error",
      detail: error instanceof Error ? error.message : String(error),
      url: blobUrl,
    });
    return undefined;
  }
  if (content === undefined) {
    recordAttempt(input.attempts, input.checkedAt, {
      source: "changelog-file",
      outcome: "miss",
      detail: `${input.path} not found`,
      url: blobUrl,
    });
    return undefined;
  }
  const window = extractChangelogWindow({
    markdown: content,
    effectiveFromVersion: input.candidate.effectiveFromVersion,
    targetVersion: input.candidate.targetVersion,
  });
  if (window === undefined) {
    recordAttempt(input.attempts, input.checkedAt, {
      source: "changelog-file",
      outcome: "miss",
      detail: `${input.path} found but target version window not present`,
      url: blobUrl,
    });
    return undefined;
  }
  recordAttempt(input.attempts, input.checkedAt, {
    source: "changelog-file",
    outcome: window.complete ? "hit" : "partial",
    detail: `Extracted ${String(window.matchedVersions.length)} version section(s) from ${input.path}`,
    url: blobUrl,
  });
  return {
    ...window,
    url: blobUrl,
    label: input.path,
    attempts: input.attempts,
  };
}

function buildProbePaths(repoDirectory: string | undefined): string[] {
  const paths: string[] = [];
  const cleanedDir = repoDirectory?.trim().replaceAll(/^\/+|\/+$/gu, "");
  if (cleanedDir !== undefined && cleanedDir !== "")
    paths.push(`${cleanedDir}/CHANGELOG.md`);
  for (const rootPath of ROOT_CHANGELOG_PATHS) {
    if (!paths.includes(rootPath)) paths.push(rootPath);
  }
  return paths;
}

/**
 * Probe `changelogUrl` first, then repository changelog files (`<dir>/CHANGELOG.md`,
 * `CHANGELOG.md`, `CHANGES.md`, `HISTORY.md`), stopping at the first matching window.
 */
export async function fetchChangelogFileEvidence(input: {
  readonly candidate: ResolvedRenovateCandidate;
  readonly githubRepo?: UpstreamRepoIdentity | undefined;
  readonly repoDirectory?: string | undefined;
  readonly changelogUrl?: string | undefined;
  readonly defaultBranch?: string | undefined;
  readonly github?: Pick<GitHubClient, "rawRepoFile"> | undefined;
  readonly fetchImpl?: Fetch | undefined;
  readonly now?: Date | undefined;
}): Promise<ChangelogFileEvidence | undefined> {
  const attempts: RenovateAttempt[] = [];
  const checkedAt = (input.now ?? new Date()).toISOString();
  let triedKey: string | undefined;

  if (input.changelogUrl !== undefined) {
    const direct = await tryDirectChangelogUrl({
      changelogUrl: input.changelogUrl,
      candidate: input.candidate,
      github: input.github,
      fetchImpl: input.fetchImpl,
      checkedAt,
      attempts,
    });
    if (direct.evidence !== undefined) return direct.evidence;
    triedKey = direct.triedRepoPath;
  }

  if (input.githubRepo === undefined || input.github === undefined)
    return undefined;

  for (const path of buildProbePaths(input.repoDirectory)) {
    if (
      `${input.githubRepo.owner}/${input.githubRepo.name}/${path}`.toLowerCase() ===
      triedKey
    ) {
      continue;
    }
    const hit = await probeSingleRepoFile({
      candidate: input.candidate,
      githubRepo: input.githubRepo,
      github: input.github,
      path,
      defaultBranch: input.defaultBranch,
      checkedAt,
      attempts,
    });
    if (hit !== undefined) return hit;
  }
  return undefined;
}
