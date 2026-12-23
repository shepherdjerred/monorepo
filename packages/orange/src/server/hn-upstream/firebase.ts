import { z } from "zod";
import type { FeedKind } from "@shepherdjerred/orange/shared/types.ts";
import {
  FirebaseItemSchema,
  loadFirebaseItemDetailFallback,
  loadFirebaseStoriesByIds,
  type FirebaseItem,
} from "./firebase-detail.ts";
import type { UpstreamItemDetail, UpstreamStory } from "./types.ts";

const FIREBASE_BASE_URL = "https://hacker-news.firebaseio.com/v0";
const FEED_TTL_MS = 30_000;
const ITEM_TTL_MS = 60_000;
const CACHE_MAX_ENTRIES = 2000;
const REQUEST_TIMEOUT_MS = 10_000;

const FEED_ENDPOINTS: Record<FeedKind, string> = {
  top: "topstories",
  new: "newstories",
  best: "beststories",
  ask: "askstories",
  show: "showstories",
  jobs: "jobstories",
};

const FirebaseFeedIdsSchema = z.array(z.number().int().positive());

const FirebaseUserSchema = z
  .object({
    id: z.string().min(1),
    created: z.number().int().nonnegative(),
    karma: z.number().int(),
    about: z.string().optional(),
    submitted: z.array(z.number().int().positive()).optional(),
  })
  .nullable();

export type FirebaseUser = NonNullable<z.infer<typeof FirebaseUserSchema>>;

export type FirebaseClientOptions = {
  readonly fetchImpl?: typeof fetch;
  readonly onMetric?: (
    source: "firebase" | "algolia",
    ok: boolean,
    durationMs: number,
  ) => void;
  readonly now?: () => number;
};

export type FirebaseClient = {
  readonly getFeedIds: (kind: FeedKind) => Promise<readonly number[]>;
  readonly getItem: (itemId: number) => Promise<FirebaseItem | null>;
  readonly getStoriesByIds: (
    ids: readonly number[],
  ) => Promise<readonly UpstreamStory[]>;
  readonly getUser: (username: string) => Promise<FirebaseUser | null>;
  readonly getItemDetailFallback: (
    itemId: number,
  ) => Promise<UpstreamItemDetail | null>;
  readonly invalidateItem: (itemId: number) => void;
};

type CacheEntry<T> = {
  readonly value: T;
  readonly expiresAt: number;
};

class TtlLruCache<T> {
  private readonly store = new Map<string, CacheEntry<T>>();
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(maxEntries: number, now: () => number) {
    this.maxEntries = maxEntries;
    this.now = now;
  }

  get(
    key: string,
  ): { readonly hit: true; readonly value: T } | { readonly hit: false } {
    const entry = this.store.get(key);
    if (entry === undefined) {
      return { hit: false };
    }
    if (this.now() >= entry.expiresAt) {
      this.store.delete(key);
      return { hit: false };
    }
    this.store.delete(key);
    this.store.set(key, entry);
    return { hit: true, value: entry.value };
  }

  set(key: string, value: T, ttlMs: number): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(key, { value, expiresAt: this.now() + ttlMs });
  }

  delete(key: string): void {
    this.store.delete(key);
  }
}

async function dedupeInFlight<T>(
  map: Map<string, Promise<T>>,
  key: string,
  loader: () => Promise<T>,
): Promise<T> {
  const existing = map.get(key);
  if (existing !== undefined) {
    return existing;
  }
  const pending = loader();
  map.set(key, pending);
  try {
    return await pending;
  } finally {
    map.delete(key);
  }
}

async function fetchFirebaseJson(
  fetchImpl: typeof fetch,
  onMetric: FirebaseClientOptions["onMetric"],
  now: () => number,
  path: string,
): Promise<unknown> {
  const startedAt = now();
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, REQUEST_TIMEOUT_MS);
  try {
    const response = await fetchImpl(`${FIREBASE_BASE_URL}/${path}`, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      throw new Error(
        `Firebase request failed with HTTP ${String(response.status)}`,
      );
    }
    const data: unknown = await response.json();
    onMetric?.("firebase", true, Math.max(0, now() - startedAt));
    return data;
  } catch (error) {
    onMetric?.("firebase", false, Math.max(0, now() - startedAt));
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export function createFirebaseClient(
  options: FirebaseClientOptions = {},
): FirebaseClient {
  const fetchImpl = options.fetchImpl ?? fetch;
  const onMetric = options.onMetric;
  const now = options.now ?? (() => Date.now());

  const feedCache = new TtlLruCache<readonly number[]>(32, now);
  const itemCache = new TtlLruCache<FirebaseItem | null>(
    CACHE_MAX_ENTRIES,
    now,
  );
  const userCache = new TtlLruCache<FirebaseUser | null>(
    CACHE_MAX_ENTRIES,
    now,
  );
  const inFlightFeeds = new Map<string, Promise<readonly number[]>>();
  const inFlightItems = new Map<string, Promise<FirebaseItem | null>>();
  const inFlightUsers = new Map<string, Promise<FirebaseUser | null>>();

  async function getFeedIds(kind: FeedKind): Promise<readonly number[]> {
    const cacheKey = `feed:${kind}`;
    const cached = feedCache.get(cacheKey);
    if (cached.hit) {
      return cached.value;
    }
    return dedupeInFlight(inFlightFeeds, cacheKey, async () => {
      const raw = await fetchFirebaseJson(
        fetchImpl,
        onMetric,
        now,
        `${FEED_ENDPOINTS[kind]}.json`,
      );
      const parsed = FirebaseFeedIdsSchema.parse(raw);
      feedCache.set(cacheKey, parsed, FEED_TTL_MS);
      return parsed;
    });
  }

  async function getItem(itemId: number): Promise<FirebaseItem | null> {
    const cacheKey = `item:${String(itemId)}`;
    const cached = itemCache.get(cacheKey);
    if (cached.hit) {
      return cached.value;
    }
    return dedupeInFlight(inFlightItems, cacheKey, async () => {
      const raw = await fetchFirebaseJson(
        fetchImpl,
        onMetric,
        now,
        `item/${String(itemId)}.json`,
      );
      const parsed = FirebaseItemSchema.parse(raw);
      itemCache.set(cacheKey, parsed, ITEM_TTL_MS);
      return parsed;
    });
  }

  async function getUser(username: string): Promise<FirebaseUser | null> {
    const cacheKey = `user:${username}`;
    const cached = userCache.get(cacheKey);
    if (cached.hit) {
      return cached.value;
    }
    return dedupeInFlight(inFlightUsers, cacheKey, async () => {
      const raw = await fetchFirebaseJson(
        fetchImpl,
        onMetric,
        now,
        `user/${encodeURIComponent(username)}.json`,
      );
      const parsed = FirebaseUserSchema.parse(raw);
      userCache.set(cacheKey, parsed, ITEM_TTL_MS);
      return parsed;
    });
  }

  return {
    getFeedIds,
    getItem,
    getStoriesByIds: (ids) => loadFirebaseStoriesByIds(ids, getItem),
    getUser,
    getItemDetailFallback: (itemId) =>
      loadFirebaseItemDetailFallback(itemId, getItem),
    invalidateItem: (itemId) => {
      itemCache.delete(`item:${String(itemId)}`);
    },
  };
}
