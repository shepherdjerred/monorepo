import type { SecurityAdvisorySeverity } from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { z } from "zod";
import { mapWithBoundedConcurrency } from "#activities/ops/renovate-delta/changelog-fetcher.ts";
import {
  compareSemver,
  isVersionInDeltaWindow,
} from "#activities/ops/renovate-delta/semver-utils.ts";
import type { AdvisoryImpact } from "#activities/renovate/ranking-advisories.ts";
import {
  githubReleaseSource,
  publicEvidenceUrl,
} from "#activities/renovate/ranking-diagnostics.ts";
import type { LookupTarget } from "#activities/renovate/ranking-report.ts";
import { higherAdvisorySeverity } from "./osv-severity.ts";

const GITHUB_API_URL = "https://api.github.com";
const CONCURRENCY = 4;
const TIMEOUT_MS = 15_000;
const VERSION_TOKEN_PATTERN = /v?\d+\.\d+(?:\.\d+)?(?:[-+][\w.+-]+)?/gu;

const GitHubRepoAdvisorySchema = z.object({
  ghsa_id: z.string().min(1),
  cve_id: z.string().nullable().optional(),
  html_url: z.string().optional(),
  severity: z.string().nullable().optional(),
  state: z.string().optional(),
  vulnerabilities: z
    .array(
      z.object({
        vulnerable_version_range: z.string().nullable().optional(),
        patched_versions: z.string().nullable().optional(),
      }),
    )
    .optional(),
});

const GitHubRepoAdvisoriesSchema = z.array(GitHubRepoAdvisorySchema);

export type GitHubRepoAdvisory = z.infer<typeof GitHubRepoAdvisorySchema>;

function normalizeSeverity(
  raw: string | null | undefined,
): SecurityAdvisorySeverity | undefined {
  if (raw == null) return undefined;
  switch (raw.trim().toUpperCase()) {
    case "CRITICAL":
      return "CRITICAL";
    case "HIGH":
      return "HIGH";
    case "MODERATE":
    case "MEDIUM":
      return "MEDIUM";
    case "LOW":
      return "LOW";
    default:
      return undefined;
  }
}

function normalizeId(raw: string): string {
  if (raw.toUpperCase().startsWith("CVE-")) return raw.toUpperCase();
  if (raw.toUpperCase().startsWith("GHSA-")) {
    return `GHSA-${raw.slice(5).toLowerCase()}`;
  }
  return raw;
}

function patchedVersionsInWindow(
  patched: string | null | undefined,
  fromVersion: string | null,
  targetVersion: string,
): boolean {
  if (patched == null || patched.trim() === "") return false;
  for (const match of patched.matchAll(VERSION_TOKEN_PATTERN)) {
    if (
      isVersionInDeltaWindow({
        candidateTag: match[0],
        effectiveFromVersion: fromVersion,
        targetVersion,
      })
    ) {
      return true;
    }
  }
  return false;
}

const RANGE_CLAUSE_PATTERN =
  /^(<=|>=|[<>=])?\s*(v?\d+\.\d+(?:\.\d+)?(?:[-+][\w.+-]+)?)$/u;

function evaluateComparator(
  operator: string,
  comparison: number,
): boolean | null {
  switch (operator) {
    case "<=":
      return comparison <= 0;
    case "<":
      return comparison < 0;
    case ">=":
      return comparison >= 0;
    case ">":
      return comparison > 0;
    case "=":
    case "":
      return comparison === 0;
    default:
      return null;
  }
}

export function matchesVulnerableVersionRange(
  version: string,
  rawRange: string | null | undefined,
): boolean | null {
  if (rawRange == null || rawRange.trim() === "") return null;
  const clauses = rawRange
    .split(",")
    .map((part) => part.replace(/\s*\([^)]*\)\s*$/u, "").trim())
    .filter((part) => part !== "");
  if (clauses.length === 0) return null;
  for (const clause of clauses) {
    const match = RANGE_CLAUSE_PATTERN.exec(clause);
    if (match?.[2] === undefined) return null;
    const comparison = compareSemver(version, match[2]);
    if (comparison === undefined) return null;
    const satisfied = evaluateComparator(match[1] ?? "", comparison);
    if (satisfied === null) return null;
    if (!satisfied) return false;
  }
  return true;
}

function advisoryFixedByUpdate(
  advisory: GitHubRepoAdvisory,
  fromVersion: string,
  targetVersion: string,
): boolean {
  const vulns = advisory.vulnerabilities ?? [];
  if (vulns.length === 0) return false;
  let fromAffected = false;
  let patchedInWindow = false;
  for (const vuln of vulns) {
    const fromMatch = matchesVulnerableVersionRange(
      fromVersion,
      vuln.vulnerable_version_range,
    );
    const targetMatch = matchesVulnerableVersionRange(
      targetVersion,
      vuln.vulnerable_version_range,
    );
    if (fromMatch === null || targetMatch === null || targetMatch) {
      return false;
    }
    if (fromMatch) fromAffected = true;
    if (
      patchedVersionsInWindow(vuln.patched_versions, fromVersion, targetVersion)
    ) {
      patchedInWindow = true;
    }
  }
  return fromAffected && patchedInWindow;
}

export function matchGitHubRepoAdvisories(
  entry: LookupTarget,
  advisories: readonly GitHubRepoAdvisory[],
): AdvisoryImpact | undefined {
  const targetVersion = entry.target.targetVersion;
  const fromVersion = entry.installedVersion ?? entry.target.currentVersion;
  if (targetVersion === null || targetVersion === "" || fromVersion === null) {
    return undefined;
  }
  const fixed = new Set<string>();
  const evidenceUrls = new Set<string>();
  let maxFixedSeverity: SecurityAdvisorySeverity | undefined;
  for (const advisory of advisories) {
    if (advisory.state !== undefined && advisory.state !== "published") {
      continue;
    }
    if (!advisoryFixedByUpdate(advisory, fromVersion, targetVersion)) continue;
    fixed.add(normalizeId(advisory.cve_id ?? advisory.ghsa_id));
    maxFixedSeverity = higherAdvisorySeverity(
      maxFixedSeverity,
      normalizeSeverity(advisory.severity),
    );
    const url = publicEvidenceUrl(advisory.html_url);
    if (url !== undefined) evidenceUrls.add(url);
  }
  if (fixed.size === 0) return undefined;
  return {
    state: "assessed",
    fixed: [...fixed].sort((a, b) => a.localeCompare(b)),
    added: [],
    source: "osv",
    ...(maxFixedSeverity === undefined ? {} : { maxFixedSeverity }),
    ...(evidenceUrls.size === 0 ? {} : { evidenceUrls: [...evidenceUrls] }),
  };
}

type FetchUrl = (url: string, init?: RequestInit) => Promise<Response>;

async function fetchRepoAdvisories(
  repo: { readonly owner: string; readonly name: string },
  options: {
    readonly token?: string;
    readonly fetchImpl: FetchUrl;
    readonly signal?: AbortSignal;
  },
): Promise<GitHubRepoAdvisory[] | null> {
  const url = `${GITHUB_API_URL}/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/security-advisories?per_page=30`;
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  try {
    const response = await options.fetchImpl(url, {
      headers: {
        Accept: "application/vnd.github+json",
        ...(options.token === undefined
          ? {}
          : { Authorization: `Bearer ${options.token}` }),
      },
      signal:
        options.signal === undefined
          ? timeout
          : AbortSignal.any([options.signal, timeout]),
    });
    if (response.status === 404) return [];
    if (!response.ok) return null;
    const parsed = GitHubRepoAdvisoriesSchema.safeParse(await response.json());
    return parsed.success ? parsed.data : null;
  } catch {
    options.signal?.throwIfAborted();
    return null;
  }
}

export async function readGitHubRepoAdvisories(
  targets: readonly LookupTarget[],
  options: {
    readonly token?: string;
    readonly fetchImpl?: FetchUrl;
    readonly signal?: AbortSignal;
  } = {},
): Promise<{
  readonly impacts: ReadonlyMap<LookupTarget, AdvisoryImpact>;
  readonly warnings: string[];
}> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const candidates = targets.flatMap((entry) => {
    const source = githubReleaseSource(entry);
    if (source === null || entry.target.targetVersion === null) return [];
    return [{ entry, source, key: `${source.owner}/${source.name}` }];
  });
  const uniqueRepos = new Map(
    candidates.map(({ key, source }) => [key, source]),
  );
  const failed: string[] = [];
  const fetched = new Map(
    await mapWithBoundedConcurrency(
      [...uniqueRepos.entries()],
      CONCURRENCY,
      async ([key, repo]) => {
        const result = await fetchRepoAdvisories(repo, {
          fetchImpl,
          ...(options.token === undefined ? {} : { token: options.token }),
          ...(options.signal === undefined ? {} : { signal: options.signal }),
        });
        if (result === null) failed.push(key);
        return [key, result] as const;
      },
    ),
  );
  const impacts = new Map<LookupTarget, AdvisoryImpact>();
  for (const { entry, key } of candidates) {
    const advisories = fetched.get(key);
    if (advisories == null) continue;
    const impact = matchGitHubRepoAdvisories(entry, advisories);
    if (impact !== undefined) impacts.set(entry, impact);
  }
  return {
    impacts,
    warnings:
      failed.length === 0
        ? []
        : [
            `GitHub security advisories could not be read for ${failed.sort().join(", ")}.`,
          ],
  };
}
