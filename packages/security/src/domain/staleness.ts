import { normalizeFilePath, type PointStatus } from "#shared/contract.ts";

export type StalenessCandidate = {
  readonly id: string;
  readonly filePath: string;
  readonly status: PointStatus;
};

/**
 * Return the verified points whose normalized `filePath` matches one of
 * `changedFiles`. Unverified and already-stale points are left untouched.
 */
export function matchStalePoints<T extends StalenessCandidate>(
  points: readonly T[],
  changedFiles: readonly string[],
): T[] {
  const changed = new Set(
    changedFiles
      .map((filePath) => normalizeFilePath(filePath))
      .filter((filePath) => filePath !== ""),
  );
  if (changed.size === 0) return [];
  return points.filter(
    (point) =>
      point.status === "verified" &&
      changed.has(normalizeFilePath(point.filePath)),
  );
}
