import {
  compareRankedRenovateUpdates,
  groupRenovateUpdates,
  isRenovateUpdateEligible,
  renovateTargetFromVersion,
  renovateTargetSourceKey,
  renovateTargetToVersion,
  type RenovateRankingSnapshot,
  type RenovateTarget,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";
import {
  resolveRunningVersion,
  type LiveClusterSnapshot,
} from "./cluster-versions.ts";
import { lookupRepoPin, type MainRepoManifests } from "./repo-pins.ts";
import type {
  RepoPinEntry,
  ResolvedRenovateCandidate,
} from "./version-resolver.ts";

export type RankedReleaseRange = {
  readonly target: RenovateTarget;
  readonly candidateIds: Set<string>;
  readonly filePaths: Set<string>;
  readonly intermediateVersions: readonly string[];
};

export function collectRankedReleaseRanges(
  snapshot: RenovateRankingSnapshot,
  now: number,
): RankedReleaseRange[] {
  const groups = groupRenovateUpdates(snapshot, now).toSorted((left, right) =>
    compareSelected(left.selected?.candidate, right.selected?.candidate, now),
  );
  return groups.flatMap(({ alternatives, selected }) => {
    if (selected === undefined) return [];
    const endpoint = renovateTargetToVersion(selected.target);
    const exact = alternatives.filter(
      ({ target }) =>
        renovateTargetToVersion(target) === endpoint &&
        target.digest === selected.target.digest,
    );
    const intermediateVersions = [
      ...new Set(
        alternatives
          .slice(alternatives.indexOf(selected) + 1)
          .map(({ target }) => renovateTargetToVersion(target))
          .filter((version) => version !== endpoint),
      ),
    ].sort();
    return [
      {
        target: selected.target,
        candidateIds: new Set(exact.map(({ candidate }) => candidate.id)),
        filePaths: new Set(exact.map(({ target }) => target.filePath)),
        intermediateVersions,
      },
    ];
  });
}

function compareSelected(
  left: RenovateRankingSnapshot["candidates"][number] | undefined,
  right: RenovateRankingSnapshot["candidates"][number] | undefined,
  now: number,
): number {
  if (left === undefined || right === undefined) {
    return Number(left === undefined) - Number(right === undefined);
  }
  return (
    Number(isRenovateUpdateEligible(right, now)) -
      Number(isRenovateUpdateEligible(left, now)) ||
    compareRankedRenovateUpdates(left, right)
  );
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

function sourceCacheKeyParts(
  target: RenovateTarget,
  repoPin: RepoPinEntry | undefined,
  fromVersion: string | null,
): readonly unknown[] {
  const source = [
    target.datasource ?? target.manager,
    target.packageName,
    target.lookupName ?? target.packageName,
    target.sourceUrl,
    target.changelogUrl,
    repoPin?.upstreamGithubRepo,
    repoPin?.overrideNotes,
    repoPin?.overrideUrl,
    fromVersion,
  ];
  return target.registryUrl === undefined && target.versioning === undefined
    ? source
    : [...source, target.registryUrl ?? null, target.versioning ?? null];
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
  const effectiveFromVersion = renovateTargetFromVersion(target);
  const pinnedVersion = target.currentVersion ?? target.currentValue;
  const targetVersion = renovateTargetToVersion(target);
  const runningVersion = resolveRunningVersion({
    packageName: lookupName,
    ...(repoPin?.aliases === undefined ? {} : { aliases: repoPin.aliases }),
    ecosystem,
    snapshot: cluster,
  });
  const consumers = [
    ...new Set([...range.filePaths, ...(repoPin?.consumers ?? [])]),
  ].toSorted();
  const sourceKey = sourceCacheKeyParts(target, repoPin, effectiveFromVersion);
  const rangeKey = [
    target.currentDigest,
    targetVersion,
    target.digest,
    runningVersion,
    target.updateType,
    consumers,
    ...(range.intermediateVersions.length === 0
      ? []
      : [range.intermediateVersions]),
  ];
  return {
    packageName: target.packageName,
    intermediateVersions: range.intermediateVersions,
    sourceKey: renovateTargetSourceKey(target),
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
