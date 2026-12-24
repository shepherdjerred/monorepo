import { scoreLibraryTitle } from "@shepherdjerred/streambot/sources/library.ts";
import { PlaybackCommandBoundaryError } from "@shepherdjerred/streambot/commands/playback-command-errors.ts";
import {
  parseStreamEastEvents,
  parseTVSportsLiveEvents,
  sortSportsEvents,
  STREAMEAST_HOME,
  TVSPORTSLIVE_HOME,
} from "@shepherdjerred/streambot/sports/parse-events.ts";
import type {
  SportsCatalog,
  SportsEvent,
  SportsProvider,
  SportsProviderPreference,
  SportsSearchResult,
} from "@shepherdjerred/streambot/sports/types.ts";
import type { SportsPageRenderer } from "@shepherdjerred/streambot/sports/browser/sports-browser.ts";
import { hasLolSportsCue, type LolEsportsClient } from "./lolesports.ts";
import { raceAbort } from "@shepherdjerred/streambot/util/race-abort.ts";
import { getErrorMessage } from "@shepherdjerred/streambot/util/errors.ts";
import { logger } from "@shepherdjerred/streambot/util/logger.ts";

const log = logger.child("sports");

const PROVIDER_ORDER: readonly SportsProvider[] = [
  "streameast",
  "tvsportslive",
  "lolesports",
];

const PROVIDERS = {
  streameast: { url: STREAMEAST_HOME, parse: parseStreamEastEvents },
  tvsportslive: { url: TVSPORTSLIVE_HOME, parse: parseTVSportsLiveEvents },
};

/** A listing this young is served as-is. */
export const LISTING_FRESH_MS = 90_000;
/**
 * Up to this age a listing is served immediately while a background refresh replaces it
 * (stale-while-revalidate). Older than this, callers wait for a fresh render: a game list from a
 * quarter of an hour ago has the wrong live/upcoming split.
 */
export const LISTING_STALE_MAX_MS = 15 * 60_000;
/**
 * Bound on one provider render. Decoupled from any caller's deadline so a slow render keeps going
 * after the caller gives up, and lands in the cache for the next request instead of being wasted.
 */
const LISTING_FETCH_TIMEOUT_MS = 60_000;

type ListedProvider = SportsProvider;

type ProviderListing = {
  readonly events: readonly SportsEvent[];
  readonly fetchedAt: number;
};

/** The outcome of refreshing one provider's listing, for the scheduled warm-up endpoint. */
export type ProviderRefresh =
  | { readonly ok: true; readonly events: number; readonly durationMs: number }
  | { readonly ok: false; readonly durationMs: number };

export type SportsRefreshSummary = Readonly<
  Partial<Record<ListedProvider, ProviderRefresh>>
>;

function providerRank(provider: SportsProvider): number {
  return PROVIDER_ORDER.indexOf(provider);
}

function normalizedTitle(title: string): string {
  return title
    .toLocaleLowerCase("en-US")
    .replaceAll(/[^a-z0-9]+/g, " ")
    .trim();
}

function sportsRequestTimedOut(signal: AbortSignal): boolean {
  return (
    signal.aborted &&
    signal.reason instanceof Error &&
    signal.reason.name === "TimeoutError"
  );
}

export function throwIfSportsRequestAborted(signal: AbortSignal): void {
  if (!signal.aborted) return;
  if (sportsRequestTimedOut(signal)) {
    throw new PlaybackCommandBoundaryError(
      "The sports provider took too long. Please try again later.",
      { cause: signal.reason },
    );
  }
  signal.throwIfAborted();
}

export function matchSportsEvents(
  query: string,
  events: readonly SportsEvent[],
  provider: SportsProvider | "auto",
): SportsSearchResult {
  const ranked = events
    .filter((event) => provider === "auto" || event.provider === provider)
    .map((event) => ({ event, score: scoreLibraryTitle(event.title, query) }))
    .filter(({ score }) => score >= 55)
    .toSorted(
      (left, right) =>
        right.score - left.score ||
        providerRank(left.event.provider) -
          providerRank(right.event.provider) ||
        left.event.title.localeCompare(right.event.title),
    );
  const first = ranked[0];
  if (first === undefined) return { kind: "not-found" };
  const sameEvent = ranked.filter(
    ({ event }) =>
      normalizedTitle(event.title) === normalizedTitle(first.event.title),
  );
  const secondDistinct = ranked.find(
    ({ event }) =>
      normalizedTitle(event.title) !== normalizedTitle(first.event.title),
  );
  if (
    secondDistinct !== undefined &&
    first.score < 94 &&
    first.score - secondDistinct.score < 7
  ) {
    return {
      kind: "ambiguous",
      events: ranked.slice(0, 5).map(({ event }) => event),
    };
  }
  const candidates = sameEvent
    .map(({ event }) => event)
    .toSorted(
      (left, right) =>
        providerRank(left.provider) - providerRank(right.provider),
    );
  // TvSportsLive's feed does not supply kickoff times. Let its unknown-time
  // posts reach the resolver, which verifies real A/V before playback. A
  // definitely scheduled StreamEast event must still remain upcoming.
  const playable = candidates.filter((event) => event.status !== "scheduled");
  if (playable.length > 0) return { kind: "found", events: playable };
  return candidates[0]?.status === "scheduled"
    ? { kind: "upcoming", event: candidates[0] }
    : { kind: "found", events: candidates };
}

/**
 * Today's sports listings, cached per provider and shared by every caller (web, voice, history,
 * the scheduled warm-up).
 *
 * Each provider is rendered through headless Chrome, and TVSportsLive can spend most of its 20s
 * budget in a Cloudflare loop. Rendering on every request made each listing as slow as the slowest
 * provider. The cache keeps providers independent: one provider's render never waits on another's,
 * concurrent callers share one in-flight render per provider, and a listing younger than
 * {@link LISTING_STALE_MAX_MS} is answered at once while a background render replaces it. Nothing
 * here runs on a timer; renders start only from a request or `refreshAll`.
 */
export class SportsService implements SportsCatalog {
  private readonly listings = new Map<ListedProvider, ProviderListing>();
  private readonly inFlight = new Map<
    ListedProvider,
    Promise<readonly SportsEvent[]>
  >();
  private readonly now: () => number;

  constructor(
    private readonly browser: SportsPageRenderer,
    private readonly lol?: LolEsportsClient,
    options: { readonly now?: () => number } = {},
  ) {
    this.now = options.now ?? Date.now;
  }

  /** Providers `auto` covers: LoL only when its client is configured. */
  private autoProviders(): readonly ListedProvider[] {
    return PROVIDER_ORDER.filter(
      (p) => p !== "lolesports" || this.lol !== undefined,
    );
  }

  /** One render per provider at a time; every caller joins it. */
  private fetchListing(
    provider: ListedProvider,
  ): Promise<readonly SportsEvent[]> {
    const pending = this.inFlight.get(provider);
    if (pending !== undefined) return pending;
    const tracked = this.renderListing(provider);
    this.inFlight.set(provider, tracked);
    return tracked;
  }

  /** Render one provider and cache the result; always clears its in-flight slot. */
  private async renderListing(
    provider: ListedProvider,
  ): Promise<readonly SportsEvent[]> {
    const startedAt = this.now();
    try {
      const events = await this.renderProvider(
        provider,
        AbortSignal.timeout(LISTING_FETCH_TIMEOUT_MS),
      );
      this.listings.set(provider, { events, fetchedAt: startedAt });
      return events;
    } finally {
      this.inFlight.delete(provider);
    }
  }

  private async renderProvider(
    provider: ListedProvider,
    signal: AbortSignal,
  ): Promise<readonly SportsEvent[]> {
    if (provider === "lolesports") {
      if (this.lol === undefined)
        throw new PlaybackCommandBoundaryError(
          "LoL Esports listings are unavailable.",
        );
      return await this.lol.list(signal, {});
    }
    const current = PROVIDERS[provider];
    return current.parse(await this.browser.html(current.url, signal));
  }

  /** Replace a stale listing without making anyone wait; a failure keeps the stale one. */
  private async refreshInBackground(provider: ListedProvider): Promise<void> {
    try {
      await this.fetchListing(provider);
    } catch (error) {
      log.warn("sports listing refresh failed; serving the cached listing", {
        provider,
        error: getErrorMessage(error),
      });
    }
  }

  /** Cached when fresh, cached plus a background refresh when stale, otherwise a shared render. */
  private async listProvider(
    provider: ListedProvider,
    signal: AbortSignal,
  ): Promise<readonly SportsEvent[]> {
    const cached = this.listings.get(provider);
    const age = cached === undefined ? Infinity : this.now() - cached.fetchedAt;
    if (cached !== undefined && age < LISTING_FRESH_MS) return cached.events;
    if (cached !== undefined && age < LISTING_STALE_MAX_MS) {
      void this.refreshInBackground(provider);
      return cached.events;
    }
    return await raceAbort(this.fetchListing(provider), signal);
  }

  /**
   * Re-render every provider now, regardless of cache age, for the scheduled warm-up. Joins a render
   * already in flight. Never throws: each provider reports its own outcome.
   */
  async refreshAll(): Promise<SportsRefreshSummary> {
    const providers = this.autoProviders();
    const outcomes = await Promise.all(
      providers.map(
        async (provider): Promise<[ListedProvider, ProviderRefresh]> => {
          const startedAt = this.now();
          try {
            const events = await this.fetchListing(provider);
            return [
              provider,
              {
                ok: true,
                events: events.length,
                durationMs: this.now() - startedAt,
              },
            ];
          } catch {
            return [
              provider,
              { ok: false, durationMs: this.now() - startedAt },
            ];
          }
        },
      ),
    );
    return Object.fromEntries(outcomes);
  }

  async listSchedule(
    signal: AbortSignal,
    options: { league?: string; range?: "today" | "week"; timeZone?: string },
  ) {
    if (this.lol === undefined)
      throw new PlaybackCommandBoundaryError(
        "LoL Esports listings are unavailable.",
      );
    return await this.lol.list(signal, options);
  }

  async listToday(
    signal: AbortSignal,
    provider: SportsProviderPreference = "auto",
  ): Promise<readonly SportsEvent[]> {
    throwIfSportsRequestAborted(signal);
    const selected = provider === "auto" ? this.autoProviders() : [provider];
    const results = await Promise.allSettled(
      selected.map(async (name) => await this.listProvider(name, signal)),
    );
    // A slow provider must not discard games already returned by the other.
    // Explicit cancellation still stops the request, even with partial results.
    if (!sportsRequestTimedOut(signal)) throwIfSportsRequestAborted(signal);
    const events = sortSportsEvents(
      results.flatMap((result) =>
        result.status === "fulfilled" ? result.value : [],
      ),
    );
    if (events.length === 0) throwIfSportsRequestAborted(signal);
    if (results.every((result) => result.status === "rejected")) {
      throw new PlaybackCommandBoundaryError(
        "Sports listings are temporarily unavailable. Please try again later.",
        {
          cause: new AggregateError(
            results.map((result): unknown => result.reason),
            "Selected sports providers failed",
          ),
        },
      );
    }
    return events;
  }

  async search(
    query: string,
    provider: SportsProvider | "auto",
    signal: AbortSignal,
  ): Promise<SportsSearchResult> {
    const lolRequest =
      provider === "lolesports" ||
      (provider === "auto" && hasLolSportsCue(query));
    const events = lolRequest
      ? await this.listSchedule(signal, { range: "week" })
      : await this.listToday(signal, provider);
    return matchSportsEvents(
      query,
      events,
      lolRequest ? "lolesports" : provider,
    );
  }
}
