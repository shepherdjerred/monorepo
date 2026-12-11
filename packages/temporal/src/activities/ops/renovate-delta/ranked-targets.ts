import {
  compareRankedRenovateUpdates,
  isRenovateUpdateEligible,
  type RenovateRankingSnapshot,
  type RenovateTarget,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";
import {
  resolveRunningVersion,
  type LiveClusterSnapshot,
} from "./cluster-versions.ts";
import { lookupRepoPin, type MainRepoManifests } from "./repo-pins.ts";
import { normalizeVersionString } from "./semver-utils.ts";
import type { ResolvedRenovateCandidate } from "./version-resolver.ts";

export type RankedReleaseRange = {
  readonly target: RenovateTarget;
  readonly candidateIds: Set<string>;
  readonly filePaths: Set<string>;
};

export function collectRankedReleaseRanges(
  snapshot: RenovateRankingSnapshot,
  now: number,
): RankedReleaseRange[] {
  const queue = snapshot.candidates.toSorted(
    (left, right) =>
      Number(isRenovateUpdateEligible(right, now)) -
        Number(isRenovateUpdateEligible(left, now)) ||
      compareRankedRenovateUpdates(left, right),
  );
  const ranges = new Map<string, RankedReleaseRange>();
  for (const candidate of queue) {
    for (const target of candidate.targets) {
      const effectiveFromVersion =
        target.installedVersion ??
        target.currentVersion ??
        normalizeVersionString(target.currentValue);
      const key = JSON.stringify([
        target.datasource,
        target.packageName,
        target.lookupName,
        target.sourceUrl,
        target.changelogUrl,
        effectiveFromVersion,
        target.currentDigest,
        target.targetVersion ?? target.targetValue,
        target.digest,
      ]);
      const range = ranges.get(key) ?? {
        target,
        candidateIds: new Set<string>(),
        filePaths: new Set<string>(),
      };
      range.candidateIds.add(candidate.id);
      range.filePaths.add(target.filePath);
      ranges.set(key, range);
    }
  }
  return [...ranges.values()];
}

function updateType(
  target: RenovateTarget,
): ResolvedRenovateCandidate["updateType"] {
  if (target.updateType === undefined) return "unknown";
  switch (target.updateType) {
    case "major":
    case "minor":
    case "patch":
    case "digest":
    case "pin":
      return target.updateType;
    default:
      return "unknown";
  }
}

function hashRangeKey(parts: readonly unknown[]): string {
  return new Bun.CryptoHasher("sha256")
    .update(JSON.stringify(parts))
    .digest("hex");
}

export function resolveRankedReleaseRange(
  range: RankedReleaseRange,
  manifests: MainRepoManifests,
  cluster: LiveClusterSnapshot,
): ResolvedRenovateCandidate & { readonly legacyCacheKey: string } {
  const { target } = range;
  const lookupName = target.lookupName ?? target.packageName;
  const repoPin =
    lookupRepoPin(manifests, lookupName) ??
    lookupRepoPin(manifests, target.packageName);
  const ecosystem = target.datasource ?? target.manager;
  const effectiveFromVersion =
    target.installedVersion ??
    target.currentVersion ??
    normalizeVersionString(target.currentValue);
  const pinnedVersion = target.currentVersion ?? target.currentValue;
  const targetVersion = target.targetVersion ?? target.targetValue;
  const runningVersion = resolveRunningVersion({
    packageName: lookupName,
    ...(repoPin?.aliases === undefined ? {} : { aliases: repoPin.aliases }),
    ecosystem,
    snapshot: cluster,
  });
  const consumers = [
    ...new Set([...range.filePaths, ...(repoPin?.consumers ?? [])]),
  ].toSorted();
  const sourceKey = [
    ecosystem,
    target.packageName,
    lookupName,
    target.sourceUrl,
    target.changelogUrl,
    repoPin?.upstreamGithubRepo,
    repoPin?.overrideNotes,
    repoPin?.overrideUrl,
    effectiveFromVersion,
  ];
  const rangeKey = [
    target.currentDigest,
    targetVersion,
    target.digest,
    runningVersion,
    target.updateType,
    consumers,
  ];
  return {
    packageName: target.packageName,
    lookupName,
    sourceUrl: target.sourceUrl,
    changelogUrl: target.changelogUrl,
    currentDigest: target.currentDigest,
    targetDigest: target.digest,
    runningVersion,
    pinnedVersion,
    effectiveFromVersion,
    targetVersion,
    consumers,
    ecosystem,
    updateType: updateType(target),
    repoPin,
    cacheKey: hashRangeKey([
      "ranked-release-range-v2",
      ...sourceKey,
      ...rangeKey,
    ]),
    legacyCacheKey: hashRangeKey([
      "ranked-release-range-v1",
      ...sourceKey,
      pinnedVersion,
      ...rangeKey,
    ]),
  };
}
