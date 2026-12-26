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

type CachedItemEntry = {
  readonly value: UpstreamItemDetail | null;
  readonly loadedAt: number;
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

export function createAlgoliaClient(
  options: AlgoliaClientOptions = {},
): AlgoliaClient {
  const fetchImpl = options.fetchImpl ?? fetch;
  const onMetric = options.onMetric;
  const now = options.now ?? (() => Date.now());
  const itemCache = new Map<number, CachedItemEntry>();
  const itemRequests = new Map<number, Promise<UpstreamItemDetail | null>>();

  function requestJson(path: string, allowNotFound = false): Promise<unknown> {
    return requestAlgoliaJson(
      { fetchImpl, onMetric, now },
      path,
      allowNotFound,
    );
  }

  function writeCachedItem(
    itemId: number,
    value: UpstreamItemDetail | null,
  ): void {
    if (itemCache.has(itemId)) {
      itemCache.delete(itemId);
    } else if (itemCache.size >= ITEM_CACHE_MAX_ENTRIES) {
      const oldestKey = itemCache.keys().next().value;
      if (oldestKey !== undefined) itemCache.delete(oldestKey);
    }
    itemCache.set(itemId, { value, loadedAt: now() });
  }

  async function requestItem(
    itemId: number,
  ): Promise<UpstreamItemDetail | null> {
    const raw = await requestJson(`items/${String(itemId)}`, true);
    return raw === null
      ? null
      : mapAlgoliaItemToDetail(AlgoliaRawItemSchema.parse(raw));
  }

  /** Loads an item, sharing one request between everyone who asks for it. */
  async function loadItem(itemId: number): Promise<UpstreamItemDetail | null> {
    const request = itemRequests.get(itemId) ?? requestItem(itemId);
    itemRequests.set(itemId, request);
    // A write during the request replaces it, as its answer is out of date.
    const isCurrent = () => itemRequests.get(itemId) === request;
    try {
      const detail = await request;
      if (isCurrent()) writeCachedItem(itemId, detail);
      return detail;
    } finally {
      if (isCurrent()) itemRequests.delete(itemId);
    }
  }

  async function refreshItem(itemId: number): Promise<void> {
    try {
      await loadItem(itemId);
    } catch {
      // The metric records the failure, and the older copy is still served.
    }
  }

  async function getItem(itemId: number): Promise<UpstreamItemDetail | null> {
    const cached = itemCache.get(itemId);
    if (cached === undefined) return loadItem(itemId);
    const age = now() - cached.loadedAt;
    // A missing item may have been posted moments ago, so ask again sooner.
    const usableMs = cached.value === null ? ITEM_FRESH_MS : ITEM_STALE_MS;
    if (age >= usableMs) return loadItem(itemId);
    // Reinserting keeps the most recently read items when the cache is full.
    itemCache.delete(itemId);
    itemCache.set(itemId, cached);
    if (age >= ITEM_FRESH_MS) void refreshItem(itemId);
    return cached.value;
  }

  async function search(
    input: SearchQueryInput,
  ): Promise<UpstreamSearchResult> {
    const endpoint = input.sort === "date" ? "search_by_date" : "search";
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
  }

  async function getFrontPageByDate(
    dayIso: string,
    page: number,
  ): Promise<UpstreamFeedPage> {
    const { startSec, endSec } = parseUtcDayWindow(dayIso);
    // With no query text, Algolia's `search` ranks that day's stories by points
    // (the `front_page` tag only reflects stories currently on the live front page).
    const params = new URLSearchParams({
      tags: "story",
      page: String(Math.max(0, page)),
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
  }

  async function getUserActivityPage(
    username: string,
    kind: "story" | "comment",
    page: number,
  ): Promise<UpstreamSearchResult> {
    const safePage = Math.max(0, Math.min(50, page));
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
      itemRequests.delete(itemId);
      itemCache.delete(itemId);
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
