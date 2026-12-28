import type { SearchQueryInput } from "@shepherdjerred/orange/shared/types.ts";
import {
  buildSearchParams,
  DEFAULT_HITS_PER_PAGE,
  mapAlgoliaItemToDetail,
  mapHitToStory,
  mapSearchHits,
  parseUtcDayWindow,
} from "./algolia-mappers.ts";
import {
  AlgoliaRawItemSchema,
  AlgoliaSearchResponseSchema,
} from "./algolia-schemas.ts";
import { createSwrCache } from "./swr-cache.ts";
import type {
  UpstreamFeedPage,
  UpstreamItemDetail,
  UpstreamSearchHit,
  UpstreamSearchResult,
  UpstreamStory,
} from "./types.ts";

const ALGOLIA_BASE_URL = "https://hn.algolia.com/api/v1";
const REQUEST_TIMEOUT_MS = 10_000;
const ITEM_FRESH_MS = 45_000;
// Loading a thread takes Algolia seconds at times, so an older copy is served
// while a new one loads.
const ITEM_STALE_MS = 10 * 60_000;
const ITEM_CACHE_MAX_ENTRIES = 1000;
const LIST_FRESH_MS = 60_000;
const LIST_STALE_MS = 5 * 60_000;
const PAST_FRONT_FRESH_MS = 5 * 60_000;
const PAST_FRONT_STALE_MS = 30 * 60_000;
const LIST_CACHE_MAX_ENTRIES = 300;
const USER_ACTIVITY_LIMIT = 20;
const IDS_PER_REQUEST = 100;

export type AlgoliaClientOptions = {
  readonly fetchImpl?: typeof fetch;
  readonly onMetric?: (
    source: "firebase" | "algolia",
    ok: boolean,
    durationMs: number,
  ) => void;
  readonly now?: () => number;
};

export type AlgoliaUserActivity = {
  readonly recentStories: readonly UpstreamSearchHit[];
  readonly recentComments: readonly UpstreamSearchHit[];
};

export type AlgoliaClient = {
  readonly fetchAlgoliaItem: (
    itemId: number,
  ) => Promise<UpstreamItemDetail | null>;
  readonly searchAlgolia: (
    input: SearchQueryInput,
  ) => Promise<UpstreamSearchResult>;
  readonly fetchFrontPageByDate: (
    dayIso: string,
    page: number,
  ) => Promise<UpstreamFeedPage>;
  readonly fetchTopStoriesByDay: (
    dayIso: string,
    limit: number,
  ) => Promise<readonly UpstreamStory[]>;
  readonly fetchItemsByIds: (
    ids: readonly number[],
  ) => Promise<readonly UpstreamSearchHit[]>;
  readonly fetchUserActivity: (
    username: string,
  ) => Promise<AlgoliaUserActivity>;
  readonly fetchUserActivityPage: (
    username: string,
    kind: "story" | "comment",
    page: number,
  ) => Promise<UpstreamSearchResult>;
  readonly refreshItem: (itemId: number) => Promise<void>;
  readonly invalidateItem: (itemId: number) => void;
};

async function requestAlgoliaJson(
  ctx: {
    readonly fetchImpl: typeof fetch;
    readonly onMetric: AlgoliaClientOptions["onMetric"];
    readonly now: () => number;
  },
  path: string,
  allowNotFound = false,
): Promise<unknown> {
  const { fetchImpl, onMetric, now } = ctx;
  const startedAt = now();
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, REQUEST_TIMEOUT_MS);
  try {
    const response = await fetchImpl(`${ALGOLIA_BASE_URL}/${path}`, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    if (allowNotFound && response.status === 404) {
      onMetric?.("algolia", true, Math.max(0, now() - startedAt));
      return null;
    }
    if (!response.ok) {
      throw new Error(
        `Algolia request failed with HTTP ${String(response.status)}`,
      );
    }
    const data: unknown = await response.json();
    onMetric?.("algolia", true, Math.max(0, now() - startedAt));
    return data;
  } catch (error) {
    onMetric?.("algolia", false, Math.max(0, now() - startedAt));
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function createAlgoliaCaches(now: () => number) {
  const isPastDay = (key: string) =>
    key.slice(0, 10) < new Date(now()).toISOString().slice(0, 10);
  const listOpts = {
    maxEntries: LIST_CACHE_MAX_ENTRIES,
    freshMs: LIST_FRESH_MS,
    staleMs: LIST_STALE_MS,
    now,
  };
  return {
    itemCache: createSwrCache<UpstreamItemDetail | null>({
      maxEntries: ITEM_CACHE_MAX_ENTRIES,
      freshMs: ITEM_FRESH_MS,
      staleMs: (_key, value) =>
        value === null ? ITEM_FRESH_MS : ITEM_STALE_MS,
      now,
    }),
    searchCache: createSwrCache<UpstreamSearchResult>(listOpts),
    frontCache: createSwrCache<UpstreamFeedPage>({
      maxEntries: 200,
      freshMs: (key) => (isPastDay(key) ? PAST_FRONT_FRESH_MS : LIST_FRESH_MS),
      staleMs: (key) => (isPastDay(key) ? PAST_FRONT_STALE_MS : LIST_STALE_MS),
      now,
    }),
    userActivityCache: createSwrCache<AlgoliaUserActivity>(listOpts),
    userActivityPageCache: createSwrCache<UpstreamSearchResult>(listOpts),
  };
}

export function createAlgoliaClient(
  options: AlgoliaClientOptions = {},
): AlgoliaClient {
  const fetchImpl = options.fetchImpl ?? fetch;
  const onMetric = options.onMetric;
  const now = options.now ?? (() => Date.now());
  const {
    itemCache,
    searchCache,
    frontCache,
    userActivityCache,
    userActivityPageCache,
  } = createAlgoliaCaches(now);

  function requestJson(path: string, allowNotFound = false): Promise<unknown> {
    return requestAlgoliaJson(
      { fetchImpl, onMetric, now },
      path,
      allowNotFound,
    );
  }

  async function requestItem(
    itemId: number,
  ): Promise<UpstreamItemDetail | null> {
    const raw = await requestJson(`items/${String(itemId)}`, true);
    return raw === null
      ? null
      : mapAlgoliaItemToDetail(AlgoliaRawItemSchema.parse(raw));
  }

  function refreshItem(itemId: number): Promise<void> {
    return itemCache.refresh(String(itemId), () => requestItem(itemId));
  }

  function getItem(itemId: number): Promise<UpstreamItemDetail | null> {
    return itemCache.getOrLoad(String(itemId), () => requestItem(itemId));
  }

  async function search(
    input: SearchQueryInput,
  ): Promise<UpstreamSearchResult> {
    const endpoint = input.sort === "date" ? "search_by_date" : "search";
    const key = JSON.stringify({ endpoint, input });
    return searchCache.getOrLoad(key, async () => {
      const params = buildSearchParams(input, Math.floor(now() / 1000));
      const parsed = AlgoliaSearchResponseSchema.parse(
        await requestJson(`${endpoint}?${params.toString()}`),
      );
      return {
        hits: mapSearchHits(parsed.hits),
        nbHits: parsed.nbHits,
        page: parsed.page,
        nbPages: parsed.nbPages,
      };
    });
  }

  async function getFrontPageByDate(
    dayIso: string,
    page: number,
  ): Promise<UpstreamFeedPage> {
    const safePage = Math.max(0, page);
    return frontCache.getOrLoad(`${dayIso}:${String(safePage)}`, async () => {
      const { startSec, endSec } = parseUtcDayWindow(dayIso);
      // With no query text, Algolia's `search` ranks that day's stories by points
      // (the `front_page` tag only reflects stories currently on the live front page).
      const params = new URLSearchParams({
        tags: "story",
        page: String(safePage),
        hitsPerPage: String(DEFAULT_HITS_PER_PAGE),
        numericFilters: `created_at_i>=${String(startSec)},created_at_i<${String(endSec)}`,
      });
      const parsed = AlgoliaSearchResponseSchema.parse(
        await requestJson(`search?${params.toString()}`),
      );
      const items: UpstreamStory[] = [];
      for (const rawHit of parsed.hits) {
        const story = mapHitToStory(rawHit);
        if (story !== null) items.push(story);
      }
      return {
        items,
        totalIds: parsed.nbHits,
        page: parsed.page,
        hasMore: parsed.page + 1 < parsed.nbPages,
      };
    });
  }

  async function getTopStoriesByDay(
    dayIso: string,
    limit: number,
  ): Promise<readonly UpstreamStory[]> {
    const { startSec, endSec } = parseUtcDayWindow(dayIso);
    // With no query text, Algolia's `search` ranks by points.
    const params = new URLSearchParams({
      tags: "story",
      hitsPerPage: String(limit),
      numericFilters: `created_at_i>=${String(startSec)},created_at_i<${String(endSec)}`,
    });
    const { hits } = AlgoliaSearchResponseSchema.parse(
      await requestJson(`search?${params.toString()}`),
    );
    return hits.flatMap((hit) => mapHitToStory(hit) ?? []);
  }

  async function getItemsByIds(
    ids: readonly number[],
  ): Promise<readonly UpstreamSearchHit[]> {
    const batches: string[] = [];
    for (let start = 0; start < ids.length; start += IDS_PER_REQUEST) {
      const batch = ids.slice(start, start + IDS_PER_REQUEST);
      const params = new URLSearchParams({
        filters: batch.map((id) => `objectID:${String(id)}`).join(" OR "),
        hitsPerPage: String(batch.length),
      });
      batches.push(`search?${params.toString()}`);
    }
    const responses = await Promise.all(
      batches.map(async (path) =>
        AlgoliaSearchResponseSchema.parse(await requestJson(path)),
      ),
    );
    return responses.flatMap(({ hits }) => mapSearchHits(hits));
  }

  async function getUserActivity(
    username: string,
  ): Promise<AlgoliaUserActivity> {
    return userActivityCache.getOrLoad(username.toLowerCase(), async () => {
      const [storiesRaw, commentsRaw] = await Promise.all([
        requestJson(
          `search_by_date?${new URLSearchParams({ tags: `story,author_${username}`, hitsPerPage: String(USER_ACTIVITY_LIMIT) }).toString()}`,
        ),
        requestJson(
          `search_by_date?${new URLSearchParams({ tags: `comment,author_${username}`, hitsPerPage: String(USER_ACTIVITY_LIMIT) }).toString()}`,
        ),
      ]);
      return {
        recentStories: mapSearchHits(
          AlgoliaSearchResponseSchema.parse(storiesRaw).hits,
        ),
        recentComments: mapSearchHits(
          AlgoliaSearchResponseSchema.parse(commentsRaw).hits,
        ),
      };
    });
  }

  async function getUserActivityPage(
    username: string,
    kind: "story" | "comment",
    page: number,
  ): Promise<UpstreamSearchResult> {
    const safePage = Math.max(0, Math.min(50, page));
    const key = `${username.toLowerCase()}:${kind}:${String(safePage)}`;
    return userActivityPageCache.getOrLoad(key, async () => {
      const params = new URLSearchParams({
        tags: `${kind},author_${username}`,
        hitsPerPage: "30",
        page: String(safePage),
      });
      const raw = await requestJson(`search_by_date?${params.toString()}`);
      const parsed = AlgoliaSearchResponseSchema.parse(raw);
      return {
        hits: mapSearchHits(parsed.hits),
        nbHits: parsed.nbHits,
        page: parsed.page,
        nbPages: parsed.nbPages,
      };
    });
  }

  return {
    fetchAlgoliaItem: getItem,
    searchAlgolia: search,
    fetchFrontPageByDate: getFrontPageByDate,
    fetchTopStoriesByDay: getTopStoriesByDay,
    fetchItemsByIds: getItemsByIds,
    fetchUserActivity: getUserActivity,
    fetchUserActivityPage: getUserActivityPage,
    refreshItem,
    invalidateItem: (itemId: number) => {
      itemCache.delete(String(itemId));
    },
  };
}

export function fetchAlgoliaItem(
  itemId: number,
  options?: AlgoliaClientOptions,
): Promise<UpstreamItemDetail | null> {
  return createAlgoliaClient(options).fetchAlgoliaItem(itemId);
}

export function searchAlgolia(
  input: SearchQueryInput,
  options?: AlgoliaClientOptions,
): Promise<UpstreamSearchResult> {
  return createAlgoliaClient(options).searchAlgolia(input);
}

export function fetchFrontPageByDate(
  dayIso: string,
  page: number,
  options?: AlgoliaClientOptions,
): Promise<UpstreamFeedPage> {
  return createAlgoliaClient(options).fetchFrontPageByDate(dayIso, page);
}

export function fetchUserActivity(
  username: string,
  options?: AlgoliaClientOptions,
): Promise<AlgoliaUserActivity> {
  return createAlgoliaClient(options).fetchUserActivity(username);
}
