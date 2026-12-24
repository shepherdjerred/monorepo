import type { SportsPageRenderer } from "./browser/sports-browser.ts";
import type {
  PreparedSportsInput,
  PrepareSportsInput,
} from "./prepared-input.ts";
import { prepareLoaderHls } from "./loader-hls.ts";
import { prepareClearKey } from "./clearkey.ts";
import { SportsPlaybackError } from "./failures.ts";
import { raceAbort } from "@shepherdjerred/streambot/util/race-abort.ts";

type Page = { html: string; headers: Readonly<Record<string, string>> };
type Candidate = { url: string };

function rootTitle(html: string): string | undefined {
  const title = /<title[^>]*>([^<]*)<\/title>/iu.exec(html)?.[1];
  const plain = title
    ?.replaceAll("&amp;", "&")
    .replaceAll("&#39;", "'")
    .replace(/\s*\|\s*StreamEast.*$/iu, "")
    .trim();
  return plain === "" ? undefined : plain;
}

function assertFreeStreams(html: string): void {
  const streams = html.match(/<li\b[^>]+data-stream-i="\d+"[^>]*>/giu) ?? [];
  if (
    streams.length > 0 &&
    streams.every((tag) => /\bclass="[^"]*\bis-pro\b/iu.test(tag))
  ) {
    throw new SportsPlaybackError("subscriber-only");
  }
}

export type ValidateSportsInput = (
  input: PreparedSportsInput,
  signal: AbortSignal,
) => Promise<PreparedSportsInput>;
type LegacyResolve = (
  url: string,
  signal: AbortSignal,
) => Promise<Omit<PreparedSportsInput, "close">>;

async function prepareLegacyInput(
  url: string,
  signal: AbortSignal,
  legacy: LegacyResolve,
  validate: ValidateSportsInput,
): Promise<PreparedSportsInput> {
  const input = {
    ...(await legacy(url, signal)),
    close: () => Promise.resolve(),
  };
  try {
    const result = await validate(input, signal);
    signal.throwIfAborted();
    return result;
  } catch (error) {
    await input.close();
    throw error;
  }
}

function approvedWatch(value: string): URL {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.search ||
    url.hash ||
    (url.hostname === "v2.streameast.ga" &&
      !/^\/[a-z0-9-]+\/[\w-]+(?:\/\d+)?\/?$/iu.test(url.pathname)) ||
    !["v2.streameast.ga", "tvsportslive.fr"].includes(url.hostname)
  )
    throw new SportsPlaybackError("unsupported-format");
  return url;
}

function watchCandidates(html: string, source: URL): Candidate[] {
  const basePath = source.pathname
    .replace(/\/\d+\/?$/, "/")
    .replace(/\/?$/, "/");
  const links = [
    ...html.matchAll(/<li\b[^>]+data-stream-i="\d+"[^>]*>[\s\S]*?<\/li>/gi),
  ]
    .filter(([tag]) => !/\bis-pro\b/.test(tag))
    .flatMap(([tag]) => {
      const href = /<a\b[^>]+href="([^"]+)"/i.exec(tag)?.[1];
      if (href === undefined) return [];
      const url = new URL(href.replaceAll("&amp;", "&"), source);
      const suffix = url.pathname.slice(basePath.length);
      return url.origin === source.origin &&
        url.pathname.startsWith(basePath) &&
        /^\d+\/?$/.test(suffix) &&
        !url.search &&
        !url.hash
        ? [{ url: url.href }]
        : [];
    });
  return [
    { url: source.href },
    ...links.filter((link) => link.url !== source.href),
  ];
}

function freePlayerFrames(html: string, page: string): string[] {
  return [...html.matchAll(/<iframe\b[^>]+src=["']([^"']+)["']/gi)].flatMap(
    ([, src]) => {
      if (src === undefined) return [];
      const url = new URL(src.replaceAll("&amp;", "&"), page);
      return url.protocol === "https:" &&
        !url.username &&
        !url.password &&
        !url.port &&
        url.hostname === "v2.streameast.ga" &&
        url.pathname === "/ClearKeyEmbed.php"
        ? [url.href]
        : [];
    },
  );
}

/**
 * How long a rendered watch page, and the server that last played for an event, are reused. A
 * launch prepares the same event twice — preflight, then playback — and each preparation used to
 * re-render every page through headless Chrome and walk failing servers (15s timeouts each) again.
 */
export const WATCH_PAGE_TTL_MS = 90_000;

type Expiring<T> = { readonly value: T; readonly expiresAt: number };

/**
 * Short-lived memory of rendered watch pages and each event's working server. Rendered pages are
 * single-flight per URL. A page that fed a failed attempt is evicted, so a retry renders it again.
 */
class WatchPageCache {
  private readonly pages = new Map<string, Expiring<Promise<Page>>>();
  private readonly winners = new Map<string, Expiring<string>>();

  constructor(
    private readonly render: (
      url: string,
      signal: AbortSignal,
    ) => Promise<Page>,
    private readonly now: () => number,
    private readonly ttlMs: number,
  ) {}

  private prune(): void {
    const now = this.now();
    for (const [key, entry] of this.pages)
      if (entry.expiresAt <= now) this.pages.delete(key);
    for (const [key, entry] of this.winners)
      if (entry.expiresAt <= now) this.winners.delete(key);
  }

  /** A page from memory when one is live, else a render shared with concurrent readers. */
  async read(
    url: string,
    signal: AbortSignal,
  ): Promise<{ page: Page; cached: boolean }> {
    this.prune();
    const existing = this.pages.get(url);
    if (existing !== undefined) {
      try {
        return { page: await raceAbort(existing.value, signal), cached: true };
      } catch {
        signal.throwIfAborted();
        // The shared render failed for its first caller (for example, that caller was cancelled);
        // this reader still wants the page, so it renders its own.
        if (this.pages.get(url) === existing) this.pages.delete(url);
      }
    }
    const entry = {
      value: this.render(url, signal),
      expiresAt: this.now() + this.ttlMs,
    };
    this.pages.set(url, entry);
    try {
      return { page: await entry.value, cached: false };
    } catch (error) {
      if (this.pages.get(url) === entry) this.pages.delete(url);
      throw error;
    }
  }

  evict(urls: Iterable<string>): void {
    for (const url of urls) this.pages.delete(url);
  }

  winner(source: string): string | undefined {
    this.prune();
    return this.winners.get(source)?.value;
  }

  setWinner(source: string, candidate: string): void {
    this.winners.set(source, {
      value: candidate,
      expiresAt: this.now() + this.ttlMs,
    });
  }

  forget(source: string): void {
    this.winners.delete(source);
    this.pages.delete(source);
  }
}

/** The last-working server goes first; the rest keep the page's order. */
function winnerFirst(candidates: Candidate[], winner: string | undefined) {
  const first = candidates.find((candidate) => candidate.url === winner);
  return first === undefined
    ? candidates
    : [first, ...candidates.filter((candidate) => candidate !== first)];
}

/** The provider's native HLS loader, else a free ClearKey player frame, else `null`. */
async function modern(
  read: (url: string, signal: AbortSignal) => Promise<Page>,
  page: Page,
  url: string,
  signal: AbortSignal,
) {
  const loader = await prepareLoaderHls(page.html, url, signal, {
    headers: page.headers,
  });
  if (loader !== null) return loader;
  for (const frame of freePlayerFrames(page.html, url)) {
    const child = await read(frame, signal);
    const prepared = await prepareClearKey(child.html, frame, signal, {
      headers: child.headers,
    });
    if (prepared !== null) return prepared;
  }
  return null;
}

/** Preparation owns the entire candidate attempt, including validation and failed-lease cleanup. */
export function createSportsPreparer(
  browser: SportsPageRenderer,
  legacy: LegacyResolve,
  validate: ValidateSportsInput,
  options: { readonly now?: () => number; readonly ttlMs?: number } = {},
): PrepareSportsInput {
  const cache = new WatchPageCache(
    async (url, signal) =>
      browser.mediaPage === undefined
        ? { html: await browser.html(url, signal), headers: {} }
        : await browser.mediaPage(url, signal),
    options.now ?? Date.now,
    options.ttlMs ?? WATCH_PAGE_TTL_MS,
  );
  /** One attempt's page reader: records what it read, and whether any of it came from memory. */
  const attemptReader = (fresh: boolean) => {
    const urls = new Set<string>();
    let usedCache = false;
    return {
      urls,
      fresh,
      usedCache: () => usedCache,
      /**
       * Count the event page, read before the attempt began, as part of it. Only a remembered copy
       * is suspect: a page rendered moments ago for this very preparation is still good for its
       * server list, so a genuine server failure must not throw it away.
       */
      adopt: (url: string, cached: boolean) => {
        if (!cached) return;
        urls.add(url);
        usedCache = true;
      },
      read: async (url: string, signal: AbortSignal): Promise<Page> => {
        urls.add(url);
        if (fresh) cache.evict([url]);
        const result = await cache.read(url, signal);
        usedCache ||= result.cached;
        return result.page;
      },
    };
  };

  type Attempt = {
    readonly candidate: Candidate;
    readonly source: URL;
    readonly signal: AbortSignal;
    /** The event page this preparation already read, and whether it came from memory. */
    readonly root: { readonly page: Page; readonly cached: boolean };
  };
  const attempt = async (
    { candidate, source, signal, root }: Attempt,
    reader: ReturnType<typeof attemptReader>,
  ): Promise<PreparedSportsInput> => {
    let prepared: PreparedSportsInput | null = null;
    try {
      let candidatePage: Page;
      if (candidate.url === source.href && !reader.fresh) {
        reader.adopt(source.href, root.cached);
        candidatePage = root.page;
      } else {
        candidatePage = await reader.read(candidate.url, signal);
      }
      prepared = await modern(
        reader.read,
        candidatePage,
        candidate.url,
        signal,
      );
      if (prepared === null) {
        const direct = await legacy(candidate.url, signal);
        prepared = { ...direct, close: () => Promise.resolve() };
      }
      const result = await validate(prepared, signal);
      signal.throwIfAborted();
      return result;
    } catch (error) {
      if (prepared !== null) await prepared.close();
      throw error;
    }
  };
  /**
   * One server. A remembered page can carry a spent player ticket, so when an attempt that used one
   * fails, the same server is tried once more from freshly rendered pages before moving on.
   */
  const tryCandidate = async (
    context: Attempt,
  ): Promise<
    | { readonly ok: true; readonly result: PreparedSportsInput }
    | { readonly ok: false; readonly error: unknown }
  > => {
    let failure: unknown;
    for (const fresh of [false, true]) {
      const reader = attemptReader(fresh);
      try {
        return { ok: true, result: await attempt(context, reader) };
      } catch (error) {
        context.signal.throwIfAborted();
        cache.evict(reader.urls);
        failure = error;
        if (!reader.usedCache()) break;
      }
    }
    return { ok: false, error: failure };
  };
  return async (recipe, signal) => {
    const source = approvedWatch(recipe.sourceUrl);
    if (source.hostname === "tvsportslive.fr")
      return await prepareLegacyInput(source.href, signal, legacy, validate);
    const root = attemptReader(false);
    const page = await root.read(source.href, signal);
    if (/\bshowEndedScreen\s*:\s*true/.test(page.html)) {
      cache.forget(source.href);
      throw new SportsPlaybackError("ended");
    }
    assertFreeStreams(page.html);
    const title = rootTitle(page.html);
    const candidates = winnerFirst(
      watchCandidates(page.html, source),
      cache.winner(source.href),
    );
    let last: unknown;
    for (const candidate of candidates) {
      signal.throwIfAborted();
      const outcome = await tryCandidate({
        candidate,
        source,
        signal,
        root: { page, cached: root.usedCache() },
      });
      if (outcome.ok) {
        cache.setWinner(source.href, candidate.url);
        return title === undefined
          ? outcome.result
          : { ...outcome.result, title };
      }
      last = outcome.error;
    }
    cache.forget(source.href);
    if (last instanceof SportsPlaybackError) throw last;
    throw new SportsPlaybackError("unavailable");
  };
}
