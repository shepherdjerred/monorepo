type CacheEntry<V> = {
  readonly value: V;
  readonly loadedAt: number;
};

export type SwrCacheOptions<V> = {
  readonly maxEntries: number;
  readonly freshMs: number | ((key: string, value: V) => number);
  readonly staleMs: number | ((key: string, value: V) => number);
  readonly now: () => number;
};

export type SwrCache<V> = {
  readonly getOrLoad: (key: string, loader: () => Promise<V>) => Promise<V>;
  readonly refresh: (key: string, loader: () => Promise<V>) => Promise<void>;
  readonly delete: (key: string) => void;
  readonly clear: () => void;
};

function resolveWindow<V>(
  windowMs: number | ((key: string, value: V) => number),
  key: string,
  value: V,
): number {
  return typeof windowMs === "function" ? windowMs(key, value) : windowMs;
}

/**
 * Bounded LRU cache with stale-while-revalidate and in-flight deduplication.
 * Serves fresh values directly, refreshes stale values in the background, and
 * shares concurrent misses for the same key.
 */
export function createSwrCache<V>(options: SwrCacheOptions<V>): SwrCache<V> {
  const entries = new Map<string, CacheEntry<V>>();
  const inFlight = new Map<string, Promise<V>>();

  function write(key: string, value: V): void {
    if (entries.has(key)) {
      entries.delete(key);
    } else if (entries.size >= options.maxEntries) {
      const oldest = entries.keys().next().value;
      if (oldest !== undefined) entries.delete(oldest);
    }
    entries.set(key, { value, loadedAt: options.now() });
  }

  async function load(key: string, loader: () => Promise<V>): Promise<V> {
    const existing = inFlight.get(key);
    const request = existing ?? loader();
    if (existing === undefined) inFlight.set(key, request);
    const isCurrent = () => inFlight.get(key) === request;
    try {
      const value = await request;
      if (isCurrent()) write(key, value);
      return value;
    } finally {
      if (isCurrent()) inFlight.delete(key);
    }
  }

  async function refreshInBackground(
    key: string,
    loader: () => Promise<V>,
  ): Promise<void> {
    try {
      await load(key, loader);
    } catch {
      // Stale entry was already returned; next request retries when needed.
    }
  }

  return {
    getOrLoad: async (key, loader) => {
      const cached = entries.get(key);
      if (cached === undefined) return load(key, loader);
      const age = options.now() - cached.loadedAt;
      const staleLimit = resolveWindow(options.staleMs, key, cached.value);
      if (age >= staleLimit) return load(key, loader);
      entries.delete(key);
      entries.set(key, cached);
      const freshLimit = resolveWindow(options.freshMs, key, cached.value);
      if (age >= freshLimit) void refreshInBackground(key, loader);
      return cached.value;
    },
    refresh: refreshInBackground,
    delete: (key) => {
      inFlight.delete(key);
      entries.delete(key);
    },
    clear: () => {
      inFlight.clear();
      entries.clear();
    },
  };
}
