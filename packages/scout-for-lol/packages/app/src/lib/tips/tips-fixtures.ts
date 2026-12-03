import { QueryClient } from "@tanstack/react-query";
import type { ChampionTipsFile } from "@scout-for-lol/data/tips/output/champion-tips.ts";
import {
  loadChampionTips,
  type ChampionTipsFetcher,
} from "@scout-for-lol/data/tips/output/client.ts";
import { championTipsQuery } from "#src/lib/tips/champion-tips-query.ts";
import { diskTipsFetcher } from "@scout-for-lol/data/tips/output/disk-fetcher.fixture.ts";
import type { TipSide } from "#src/lib/tips/tip-selection.ts";

/**
 * A champion's committed generated tips file, read through the loader the way
 * the page reads it from the site origin. `undefined` for a champion the
 * generated matrix has no file for, such as Syndra.
 */
export async function tipsFileFor(
  key: string,
): Promise<ChampionTipsFile | undefined> {
  return await loadChampionTips(key, {
    fetcher: diskTipsFetcher,
    cache: new Map(),
  });
}

/**
 * A query client holding what a page sees right after the tips download for
 * `keys` failed: HTTP `status` (0 for a network failure). Rendering a page with
 * it shows how the page goes on without tips.
 */
export async function clientWithFailedTips(
  keys: readonly string[],
  status: number,
): Promise<QueryClient> {
  const queryClient = new QueryClient({
    // A server render would otherwise start the failed read over.
    defaultOptions: { queries: { retryOnMount: false } },
  });
  const fetcher: ChampionTipsFetcher = () =>
    status === 0
      ? Promise.reject(new TypeError("Failed to fetch"))
      : Promise.resolve(new Response("down", { status }));
  for (const key of keys) {
    await queryClient
      .query({
        ...championTipsQuery(key, { fetcher, cache: new Map() }),
        retry: false,
      })
      // The failure is the point: it stays in the query cache.
      .catch((error: unknown) => error);
  }
  return queryClient;
}

/** A champion with its committed tips file, ready for the selection helpers. */
export async function tipSide(key: string, name = key): Promise<TipSide> {
  return { key, name, file: await tipsFileFor(key) };
}
