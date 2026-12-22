import type { InteractiveReleaseCandidate } from "#shared/interactive-search/contract.ts";

export type ReleaseSortField = "rank" | "score" | "seeders" | "size";
export type SortDirection = "ascending" | "descending";

export function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes)) return "—";
  if (bytes < 1024) return `${String(bytes)} B`;
  const kib = bytes / 1024;
  if (kib < 1024) return `${kib.toFixed(0)} KiB`;
  const mib = kib / 1024;
  if (mib < 1024) return `${mib.toFixed(1)} MiB`;
  return `${(mib / 1024).toFixed(2)} GiB`;
}

export function formatSpeed(bytesPerSec: number | null): string {
  if (bytesPerSec === null || bytesPerSec <= 0) return "—";
  return `${formatBytes(bytesPerSec)}/s`;
}

export function formatEta(etaSeconds: number | null): string {
  if (etaSeconds === null || etaSeconds < 0) return "—";
  if (etaSeconds < 60) return `${String(etaSeconds)}s`;
  const minutes = Math.floor(etaSeconds / 60);
  if (minutes < 60) return `${String(minutes)}m ${String(etaSeconds % 60)}s`;
  const hours = Math.floor(minutes / 60);
  return `${String(hours)}h ${String(minutes % 60)}m`;
}

export function formatScore(score: number): string {
  return score > 0 ? `+${String(score)}` : String(score);
}

export function sortReleaseRows(
  rows: readonly InteractiveReleaseCandidate[],
  field: ReleaseSortField,
  direction: SortDirection,
): InteractiveReleaseCandidate[] {
  const indexed = rows.map((row, index) => ({ row, index }));
  const factor = direction === "ascending" ? 1 : -1;
  indexed.sort((left, right) => {
    if (field === "rank") {
      return factor * (left.index - right.index);
    }
    if (field === "score") {
      return (
        factor * (left.row.trashScore - right.row.trashScore) ||
        left.index - right.index
      );
    }
    if (field === "seeders") {
      return (
        factor * ((left.row.seeders ?? -1) - (right.row.seeders ?? -1)) ||
        left.index - right.index
      );
    }
    return (
      factor * (left.row.sizeBytes - right.row.sizeBytes) ||
      left.index - right.index
    );
  });
  return indexed.map((entry) => entry.row);
}

export function tierLabel(
  tier: InteractiveReleaseCandidate["providerTier"],
): string {
  if (tier === "preferred") return "Preferred";
  if (tier === "standard") return "Private";
  return "Public";
}
