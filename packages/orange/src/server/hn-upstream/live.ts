import type {
  FeedKind,
  SearchQueryInput,
} from "@shepherdjerred/orange/shared/types.ts";
import { createAlgoliaClient } from "./algolia.ts";
import { createFirebaseClient } from "./firebase.ts";
import { summarizeHit } from "./item-summary.ts";
import { parseHnHtmlToBlocks } from "./rich-text.ts";
import type {
  HnUpstream,
  UpstreamFeedPage,
  UpstreamItemDetail,
  UpstreamItemSummary,
  UpstreamSearchResult,
  UpstreamStory,
  UpstreamUserProfile,
} from "./types.ts";

export function createLiveHnUpstream(options?: {
  readonly fetchImpl?: typeof fetch;
  readonly onMetric?: (
    source: "firebase" | "algolia",
    ok: boolean,
    durationMs: number,
  ) => void;
}): HnUpstream {
  const clientOptions = {
    ...(options?.fetchImpl === undefined
      ? {}
      : { fetchImpl: options.fetchImpl }),
    ...(options?.onMetric === undefined ? {} : { onMetric: options.onMetric }),
  };
  const firebase = createFirebaseClient(clientOptions);
  const algolia = createAlgoliaClient(clientOptions);

  async function getFeedPage(
    kind: FeedKind,
    page: number,
    pageSize: number,
  ): Promise<UpstreamFeedPage> {
    const safePage = Math.max(0, page);
    const safePageSize = Math.max(1, Math.min(100, pageSize));
    const allIds = await firebase.getFeedIds(kind);
    const start = safePage * safePageSize;
    const end = start + safePageSize;
    const slice = allIds.slice(start, end);
    const items = await firebase.getStoriesByIds(slice);
    return {
      items,
      totalIds: allIds.length,
      page: safePage,
      hasMore: end < allIds.length,
    };
  }

  async function getTopStoryIds(limit: number): Promise<readonly number[]> {
    const ids = await firebase.getFeedIds("top");
    return ids.slice(0, Math.max(0, limit));
  }

  async function getStoriesByIds(
    ids: readonly number[],
  ): Promise<readonly UpstreamStory[]> {
    return firebase.getStoriesByIds(ids);
  }

  async function getItemDetail(
    itemId: number,
  ): Promise<UpstreamItemDetail | null> {
    try {
      const algoliaDetail = await algolia.fetchAlgoliaItem(itemId);
      if (algoliaDetail !== null) {
        return algoliaDetail;
      }
    } catch {
      // Fall back to Firebase recursive loader when Algolia is unavailable.
    }
    return firebase.getItemDetailFallback(itemId);
  }

  async function getItemSummaries(
    ids: readonly number[],
  ): Promise<readonly UpstreamItemSummary[]> {
    const hits = await algolia.fetchItemsByIds(ids);
    return hits.flatMap((hit) => summarizeHit(hit) ?? []);
  }

  async function getUserProfile(
    username: string,
  ): Promise<UpstreamUserProfile | null> {
    const [user, activity] = await Promise.all([
      firebase.getUser(username),
      algolia
        .fetchUserActivity(username)
        .catch(() => ({ recentStories: [], recentComments: [] })),
    ]);
    if (user === null) {
      return null;
    }
    return {
      username: user.id,
      karma: user.karma,
      created: user.created,
      aboutBlocks: parseHnHtmlToBlocks(user.about),
      recentStories: activity.recentStories,
      recentComments: activity.recentComments,
    };
  }

  async function getUserActivityPage(
    username: string,
    kind: "story" | "comment",
    page: number,
  ): Promise<UpstreamSearchResult> {
    return algolia.fetchUserActivityPage(username, kind, page);
  }

  async function search(
    input: SearchQueryInput,
  ): Promise<UpstreamSearchResult> {
    return algolia.searchAlgolia(input);
  }

  async function getFrontPageByDate(
    dayIso: string,
    page: number,
  ): Promise<UpstreamFeedPage> {
    return algolia.fetchFrontPageByDate(dayIso, page);
  }

  async function getTopStoriesByDay(
    dayIso: string,
    limit: number,
  ): Promise<readonly UpstreamStory[]> {
    return algolia.fetchTopStoriesByDay(dayIso, limit);
  }

  function invalidateItemCache(itemId: number): void {
    firebase.invalidateItem(itemId);
    algolia.invalidateItem(itemId);
  }

  return {
    getFeedPage,
    getTopStoryIds,
    getStoriesByIds,
    getItemDetail,
    getItemSummaries,
    getUserProfile,
    getUserActivityPage,
    search,
    getFrontPageByDate,
    getTopStoriesByDay,
    refreshItemCache: algolia.refreshItem,
    invalidateItemCache,
  };
}
