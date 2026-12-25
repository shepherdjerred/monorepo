import type { ProviderSearchPage } from "#integrations/providers.ts";

const MAX_AGE_MS = 10 * 60_000;
const MAX_PAGES = 200;

export type ObservedSearchPage = ProviderSearchPage & { observedAt: number };

/**
 * Search pages one worker process has just read. Every episode of a show asks a
 * tracker the same question, and a tracker answers one request every 30 seconds,
 * so without this a season of episodes spends its whole search window queueing.
 *
 * Memory only: a private tracker's download address can carry a passkey.
 */
export class SearchPageCache {
  private readonly pages = new Map<string, ObservedSearchPage>();

  async read(
    key: string,
    now: number,
    load: () => Promise<ProviderSearchPage>,
  ): Promise<ObservedSearchPage> {
    for (const [entry, page] of this.pages)
      if (now - page.observedAt > MAX_AGE_MS) this.pages.delete(entry);
    const known = this.pages.get(key);
    if (known !== undefined) return known;
    const page = { ...(await load()), observedAt: now };
    const oldest = this.pages.keys().next().value;
    if (oldest !== undefined && this.pages.size >= MAX_PAGES)
      this.pages.delete(oldest);
    this.pages.set(key, page);
    return page;
  }
}
