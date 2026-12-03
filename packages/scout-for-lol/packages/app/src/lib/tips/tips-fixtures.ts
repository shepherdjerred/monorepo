import type { ChampionTipsFile } from "@scout-for-lol/data/tips/output/champion-tips.ts";
import { loadChampionTips } from "@scout-for-lol/data/tips/output/client.ts";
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

/** A champion with its committed tips file, ready for the selection helpers. */
export async function tipSide(key: string, name = key): Promise<TipSide> {
  return { key, name, file: await tipsFileFor(key) };
}
