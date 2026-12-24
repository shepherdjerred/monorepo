import type { LookupTarget } from "#activities/renovate/ranking-report.ts";

// Targets that share a file, a current version, an installed resolution or a
// target version are one change: a mirrored pin, or a single lockfile entry.
function moveTogether(left: LookupTarget, right: LookupTarget): boolean {
  return (
    left.target.filePath === right.target.filePath ||
    left.target.currentVersion === right.target.currentVersion ||
    left.target.targetVersion === right.target.targetVersion ||
    (left.installedVersion !== null &&
      left.installedVersion === right.installedVersion)
  );
}

/**
 * Renovate puts every declaration of one package on one branch, even when the
 * declarations move between different versions. Return those as separate
 * parts, so a release that is old enough does not wait for an unrelated newer
 * one. Branches that hold several packages, and packages a groupName rule
 * keeps together, stay whole.
 */
export function independentParts(
  entries: readonly LookupTarget[],
): LookupTarget[][] {
  const packages = new Set(
    entries.map(({ target, lookupName }) =>
      JSON.stringify([target.datasource, lookupName]),
    ),
  );
  if (
    packages.size !== 1 ||
    entries.some(
      ({ configuredGroup, target }) =>
        configuredGroup ||
        target.currentVersion === null ||
        target.targetVersion === null,
    )
  )
    return [[...entries]];
  let parts: LookupTarget[][] = [];
  for (const entry of entries) {
    const joins = (part: readonly LookupTarget[]) =>
      part.some((member) => moveTogether(member, entry));
    parts = [
      ...parts.filter((part) => !joins(part)),
      [...parts.filter((part) => joins(part)).flat(), entry],
    ];
  }
  return parts;
}
