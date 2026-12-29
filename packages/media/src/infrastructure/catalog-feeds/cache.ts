import {
  CATALOG_MAX_PAGE,
  type CatalogFeed,
} from "#shared/catalog/contract.ts";

export const CATALOG_FEED_TTL_MS = 6 * 60 * 60 * 1000;
export const CATALOG_FEED_STALE_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Discover feeds change slowly and every household member asks for the same
 * pages, so one TMDB answer per feed page serves everyone fresh for six hours
 * and stale-while-revalidate for twenty-four hours past that.
 *
 * In-process on purpose: Media runs a single API replica, so there is nothing
 * to share a cache with. Within the stale window a cached page is returned
 * immediately while one single-flight refresh runs in the background; a failed
 * background refresh is swallowed so the stale page remains usable until the
 * stale window ends. Concurrent readers of a missing or fully expired page
 * share one blocking load, and a failed load is not remembered. Only TMDB's
 * own items are held here; what the household has of each title is read per
 * request, for the actor asking.
 *
 * The map cannot outgrow feeds times pages: both are validated before a key
 * is formed.
 */
async function ignoreRejection(promise: Promise<unknown>): Promise<void> {
  try {
    await promise;
  } catch {
    // Background SWR failures keep the stale entry servable until expiry.
    return;
  }
}

export class CatalogFeedCache<Page> {
  private readonly pages = new Map<string, { page: Page; loadedAt: number }>();
  private readonly loading = new Map<string, Promise<Page>>();

  constructor(
    private readonly load: (feed: CatalogFeed, page: number) => Promise<Page>,
    private readonly now: () => number = Date.now,
  ) {}

  async get(feed: CatalogFeed, page: number): Promise<Page> {
    if (!Number.isInteger(page) || page < 1 || page > CATALOG_MAX_PAGE)
      throw new Error("Catalog feed page is outside the cached range");
    const key = `${feed}:${String(page)}`;
    const held = this.pages.get(key);
    if (held !== undefined) {
      const age = this.now() - held.loadedAt;
      if (age >= 0 && age < CATALOG_FEED_TTL_MS) return held.page;
      if (
        age >= CATALOG_FEED_TTL_MS &&
        age < CATALOG_FEED_TTL_MS + CATALOG_FEED_STALE_TTL_MS
      ) {
        if (!this.loading.has(key)) {
          const started = this.refresh(key, feed, page);
          this.loading.set(key, started);
          void ignoreRejection(started);
        }
        return held.page;
      }
    }
    const current = this.loading.get(key);
    if (current !== undefined) return current;
    const started = this.refresh(key, feed, page);
    this.loading.set(key, started);
    return started;
  }

  /** Pre-warms a page of the given feeds in parallel without failing on upstream errors. */
  async warm(feeds: readonly CatalogFeed[], page = 1): Promise<void> {
    await Promise.allSettled(feeds.map((feed) => this.get(feed, page)));
  }

  private async refresh(
    key: string,
    feed: CatalogFeed,
    page: number,
  ): Promise<Page> {
    try {
      // Yield first, so the entry this clears is already registered even
      // when the loader throws before returning a promise.
      await Promise.resolve();
      const loaded = await this.load(feed, page);
      this.pages.set(key, { page: loaded, loadedAt: this.now() });
      return loaded;
    } finally {
      this.loading.delete(key);
    }
  }
}
