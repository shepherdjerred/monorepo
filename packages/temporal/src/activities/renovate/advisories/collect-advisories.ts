import {
  readRenovateAdvisories,
  renovateAdvisoryMissingVersions,
  renovateAdvisoryWarnings,
  type AdvisoryImpact,
} from "#activities/renovate/ranking-advisories.ts";
import { scanDockerImageAdvisories } from "./docker-security.ts";
import type { LookupTarget } from "#activities/renovate/ranking-report.ts";
import { readGitHubRepoAdvisories } from "./github-advisories.ts";
import { higherAdvisorySeverity } from "./osv-severity.ts";

function mergeTwoImpacts(
  left: AdvisoryImpact,
  right: AdvisoryImpact,
): AdvisoryImpact {
  const added = [...new Set([...left.added, ...right.added])].sort();
  const addedSet = new Set(added);
  const fixed = [...new Set([...left.fixed, ...right.fixed])]
    .filter((id) => !addedSet.has(id))
    .sort();
  const maxFixedSeverity = higherAdvisorySeverity(
    left.maxFixedSeverity,
    right.maxFixedSeverity,
  );
  const evidenceUrls = [
    ...new Set([...(left.evidenceUrls ?? []), ...(right.evidenceUrls ?? [])]),
  ];
  const state =
    left.state === "assessed" || right.state === "assessed"
      ? "assessed"
      : left.state;
  const source: "osv" | "trivy" =
    left.fixed.length === 0 && right.source === "trivy"
      ? "trivy"
      : right.source === "trivy" &&
          right.maxFixedSeverity === maxFixedSeverity &&
          left.maxFixedSeverity !== maxFixedSeverity
        ? "trivy"
        : (left.source ?? right.source ?? "osv");
  return {
    state,
    fixed,
    added,
    source,
    ...(maxFixedSeverity === undefined ? {} : { maxFixedSeverity }),
    ...(evidenceUrls.length === 0 ? {} : { evidenceUrls }),
  };
}

export function mergeAdvisoryImpacts(
  maps: readonly ReadonlyMap<LookupTarget, AdvisoryImpact>[],
): ReadonlyMap<LookupTarget, AdvisoryImpact> {
  const merged = new Map<LookupTarget, AdvisoryImpact>();
  for (const map of maps) {
    for (const [target, impact] of map) {
      const existing = merged.get(target);
      merged.set(
        target,
        existing === undefined ? impact : mergeTwoImpacts(existing, impact),
      );
    }
  }
  return merged;
}

export async function collectRenovateAdvisories(input: {
  readonly targets: readonly LookupTarget[];
  readonly imageScanDeadlineMs: number;
  readonly githubToken?: string;
  readonly tempDir?: string;
  readonly signal?: AbortSignal;
}): Promise<{
  readonly impacts: ReadonlyMap<LookupTarget, AdvisoryImpact>;
  readonly warnings: string[];
}> {
  const signalOpt = input.signal === undefined ? {} : { signal: input.signal };
  const [osv, github, docker] = await Promise.all([
    readRenovateAdvisories(input.targets, fetch, input.signal),
    readGitHubRepoAdvisories(input.targets, {
      ...(input.githubToken === undefined ? {} : { token: input.githubToken }),
      ...signalOpt,
    }),
    scanDockerImageAdvisories(input.targets, {
      deadlineMs: input.imageScanDeadlineMs,
      ...(input.tempDir === undefined ? {} : { tempDir: input.tempDir }),
      ...signalOpt,
    }),
  ]);
  return {
    impacts: mergeAdvisoryImpacts([osv, github.impacts, docker.impacts]),
    warnings: [
      ...renovateAdvisoryWarnings(osv.values()),
      ...renovateAdvisoryMissingVersions(osv),
      ...github.warnings,
      ...docker.warnings,
    ],
  };
}
