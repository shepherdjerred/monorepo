import type { HnUpstream } from "@shepherdjerred/orange/server/hn-upstream/types.ts";
import { FRONT_PAGE_SIZE } from "./selection.ts";

const PARALLEL_REQUESTS = 2;

/** Loads the front page's threads, so readers rarely wait for Algolia. */
export async function warmFrontPageThreads(
  upstream: Pick<HnUpstream, "getTopStoryIds" | "refreshItemCache">,
): Promise<void> {
  let waiting: number[];
  try {
    waiting = [...(await upstream.getTopStoryIds(FRONT_PAGE_SIZE))];
  } catch {
    // The next snapshot tries again. Until then readers load threads directly.
    return;
  }
  const loadNext = async (): Promise<void> => {
    const id = waiting.shift();
    if (id === undefined) return;
    await upstream.refreshItemCache(id);
    await loadNext();
  };
  await Promise.all(Array.from({ length: PARALLEL_REQUESTS }, loadNext));
}
