import {
  loadSnapshots,
  SnapshotCacheMissingError,
  type UsageSnapshot,
} from "./cache.ts";

export class BrimServiceUnavailableError extends Error {}

export async function loadStaleQuotaCache(
  cachePath: string,
  error: BrimServiceUnavailableError,
): Promise<UsageSnapshot[]> {
  try {
    const cached = await loadSnapshots(cachePath);
    return cached.map((snapshot) => ({
      ...snapshot,
      freshness: { stale: { reason: error.message } },
    }));
  } catch (cacheError: unknown) {
    if (!(cacheError instanceof SnapshotCacheMissingError)) throw cacheError;
    throw error;
  }
}
