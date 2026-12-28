/**
 * Validates that a staged/published file plan's covered media IDs are authorized
 * by the attempt's `mediaIds`.
 *
 * - Single-item attempts (movies, single episodes) must match 1-to-1.
 * - Multi-episode season packs (`attemptMediaIds.length > 1`) allow any non-empty,
 *   duplicate-free subset of `attemptMediaIds` so multi-cour anime packs (e.g.,
 *   24-episode cour-1 packs against a 60-episode TMDB Season 1) import their
 *   matched episodes instead of failing with `file_coverage_incomplete`.
 */
export function isValidPlanCoverage(
  attemptMediaIds: readonly string[],
  coveredMediaIds: readonly string[],
): boolean {
  if (attemptMediaIds.length === 0 || coveredMediaIds.length === 0)
    return false;
  if (new Set(coveredMediaIds).size !== coveredMediaIds.length) return false;
  const allowed = new Set(attemptMediaIds);
  if (coveredMediaIds.some((id) => !allowed.has(id))) return false;
  if (attemptMediaIds.length === 1) return coveredMediaIds.length === 1;
  return true;
}
