import { queryOptions, useQueries } from "@tanstack/react-query";
import type { ChampionTipsFile } from "@scout-for-lol/data/tips/output/champion-tips.ts";
import {
  ChampionTipsLoadError,
  loadChampionTips,
  type LoadChampionTipsOptions,
} from "@scout-for-lol/data/tips/output/client.ts";

/**
 * A champion's tips file as a query. React Query holds no `undefined`, so a
 * champion with no file is `null`. The file never changes within a session.
 */
export function championTipsQuery(
  key: string,
  loader: Omit<LoadChampionTipsOptions, "signal"> = {},
) {
  return queryOptions({
    queryKey: ["champion-tips", key],
    staleTime: Infinity,
    // Tips are optional, so a failed download is tried once more, quickly, and
    // then the page goes without them. A broken file would only fail again.
    retry: (count, error) =>
      error instanceof ChampionTipsLoadError && count < 1,
    retryDelay: 500,
    queryFn: async ({ signal }) =>
      (await loadChampionTips(key, { ...loader, signal })) ?? null,
  });
}

export type ChampionTipsRead = {
  /** Still loading. Tips are optional: a page renders without them meanwhile. */
  pending: boolean;
  /** Per key, in order: its file, or `undefined` for none or a failed download. */
  files: (ChampionTipsFile | undefined)[];
};

/**
 * Read several champions' tips files. A download that fails leaves the page
 * without that champion's tips; a file that breaks its contract (it does not
 * match its schema, or holds another champion) throws to the page's error
 * boundary.
 */
export function useChampionTips(keys: readonly string[]): ChampionTipsRead {
  const results = useQueries({
    queries: keys.map((key) => championTipsQuery(key)),
  });
  for (const result of results) {
    if (
      result.error !== null &&
      !(result.error instanceof ChampionTipsLoadError)
    ) {
      throw result.error;
    }
  }
  return {
    pending: results.some((result) => result.isPending),
    files: results.map((result) => result.data ?? undefined),
  };
}
