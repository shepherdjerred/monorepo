import { describe, expect, it, vi } from "vitest";
import {
  LISTING_FRESH_MS,
  LISTING_STALE_MAX_MS,
  SportsService,
} from "@shepherdjerred/streambot/sports/sports-service.ts";
import { sportsListingText } from "@shepherdjerred/streambot/sports/listing-text.ts";
import {
  STREAMEAST_HOME,
  TVSPORTSLIVE_HOME,
} from "@shepherdjerred/streambot/sports/parse-events.ts";
import {
  ChannelIdSchema,
  GuildIdSchema,
  UserIdSchema,
} from "@shepherdjerred/streambot/types/ids.ts";

const STREAM_EAST_HTML =
  '<div class="m-card m-card--live"><a class="m-card__link" href="/nfl/bears-vs-packers/" aria-label="Bears vs Packers"></a></div>';
const TV_SPORTS_HTML =
  '<h2 class="entry-title"><a href="https://tvsportslive.fr/game/">Ducks vs Kings</a></h2><p>Live now</p>';

describe("selected sports providers", () => {
  it.each([
    { provider: "streameast", url: STREAMEAST_HOME, html: STREAM_EAST_HTML },
    { provider: "tvsportslive", url: TVSPORTSLIVE_HOME, html: TV_SPORTS_HTML },
  ] as const)(
    "loads $provider without contacting the unselected provider",
    async ({ provider, url, html }) => {
      const read = vi.fn(async (target: string) =>
        target === url ? html : await Promise.withResolvers<string>().promise,
      );
      const catalog = new SportsService({
        html: read,
        runtimeStreams: async () => ({ resources: [], headers: {} }),
      });
      const signal = AbortSignal.timeout(1000);
      await expect(catalog.listToday(signal, provider)).resolves.toMatchObject([
        { provider },
      ]);
      expect(read).toHaveBeenCalledTimes(1);
      expect(read).toHaveBeenCalledWith(url, expect.any(AbortSignal));
    },
  );

  it("searches only the requested provider", async () => {
    const read = vi.fn(async () => STREAM_EAST_HTML);
    const catalog = new SportsService({
      html: read,
      runtimeStreams: async () => ({ resources: [], headers: {} }),
    });
    const signal = new AbortController().signal;
    await expect(
      catalog.search("Bears Packers", "streameast", signal),
    ).resolves.toMatchObject({
      kind: "found",
      events: [{ provider: "streameast" }],
    });
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith(STREAMEAST_HOME, expect.any(AbortSignal));
  });

  it("reports a selected-provider failure without substituting another provider", async () => {
    const read = vi.fn(async (url: string) => {
      if (url === STREAMEAST_HOME) throw new Error("provider unavailable");
      return TV_SPORTS_HTML;
    });
    const catalog = new SportsService({
      html: read,
      runtimeStreams: async () => ({ resources: [], headers: {} }),
    });
    await expect(
      catalog.listToday(new AbortController().signal, "streameast"),
    ).rejects.toThrow("Sports listings are temporarily unavailable");
    expect(read).toHaveBeenCalledTimes(1);
  });
});

function partiallyAvailableCatalog(
  successfulProvider: "streameast" | "tvsportslive",
  html: string,
) {
  const succeeded = Promise.withResolvers<undefined>();
  const catalog = new SportsService({
    html: async (url, signal) => {
      signal.throwIfAborted();
      if ((url === STREAMEAST_HOME) === (successfulProvider === "streameast")) {
        succeeded.resolve(undefined);
        return html;
      }
      return await new Promise<string>((_resolve, reject) => {
        signal.addEventListener(
          "abort",
          () => reject(new Error("provider aborted", { cause: signal.reason })),
          { once: true },
        );
      });
    },
    runtimeStreams: async () => {
      throw new Error("unexpected runtime request");
    },
  });
  // The provider's render has landed once its listing is cached, a few promise hops after the page
  // returns; a macrotask boundary lets that settle before the test moves its deadline.
  const settled = (async () => {
    await succeeded.promise;
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  })();
  return { catalog, succeeded: settled };
}

describe("partially available sports listings", () => {
  it.each([
    {
      provider: "streameast",
      html: STREAM_EAST_HTML,
      title: "Bears vs Packers",
    },
    { provider: "tvsportslive", html: TV_SPORTS_HTML, title: "Ducks vs Kings" },
  ] as const)(
    "reports the $provider games when the other provider exceeds the listing deadline",
    async ({ provider, html, title }) => {
      const { catalog, succeeded } = partiallyAvailableCatalog(provider, html);
      const deadline = new AbortController();
      const listing = sportsListingText({
        scope: {
          guildId: GuildIdSchema.parse("100000000000000001"),
          channelId: ChannelIdSchema.parse("100000000000000002"),
          userId: UserIdSchema.parse("100000000000000003"),
        },
        catalog,
        enabled: async () => true,
        signal: deadline.signal,
      });
      await succeeded;
      deadline.abort(new DOMException("deadline", "TimeoutError"));

      await expect(listing).resolves.toBe(`LIVE: ${title} (${provider})`);
    },
  );

  it("preserves caller cancellation even after a provider succeeds", async () => {
    const { catalog, succeeded } = partiallyAvailableCatalog(
      "streameast",
      STREAM_EAST_HTML,
    );
    const cancelled = new AbortController();
    const listing = catalog.listToday(cancelled.signal);
    await succeeded;
    const reason = new DOMException("cancelled", "AbortError");
    cancelled.abort(reason);

    await expect(listing).rejects.toBe(reason);
  });

  it("reports a timeout when the successful provider has no games", async () => {
    const { catalog, succeeded } = partiallyAvailableCatalog("streameast", "");
    const deadline = new AbortController();
    const listing = catalog.listToday(deadline.signal);
    await succeeded;
    deadline.abort(new DOMException("deadline", "TimeoutError"));

    await expect(listing).rejects.toThrow("The sports provider took too long");
  });
});

function cachedCatalog(read: (url: string) => Promise<string>) {
  let nowMs = 1_000_000;
  const html = vi.fn(async (url: string) => await read(url));
  const catalog = new SportsService(
    {
      html,
      runtimeStreams: async () => ({ resources: [], headers: {} }),
    },
    undefined,
    { now: () => nowMs },
  );
  return {
    catalog,
    html,
    advance: (ms: number) => {
      nowMs += ms;
    },
    callsFor: (url: string) =>
      html.mock.calls.filter(([target]) => target === url).length,
  };
}
const both = async (url: string) =>
  url === STREAMEAST_HOME ? STREAM_EAST_HTML : TV_SPORTS_HTML;
const freshSignal = () => new AbortController().signal;

describe("cached sports listings", () => {
  it("serves a fresh listing from the cache without rendering again", async () => {
    const { catalog, html, advance } = cachedCatalog(both);
    await catalog.listToday(freshSignal());
    advance(LISTING_FRESH_MS - 1);
    await expect(catalog.listToday(freshSignal())).resolves.toHaveLength(2);
    expect(html).toHaveBeenCalledTimes(2);
  });

  it("answers a stale listing at once and refreshes it in the background", async () => {
    let title = "Bears vs Packers";
    const refreshed = Promise.withResolvers<string>();
    let renders = 0;
    const { catalog, advance, callsFor } = cachedCatalog(async (url) => {
      if (url !== STREAMEAST_HOME) return TV_SPORTS_HTML;
      renders += 1;
      if (renders === 1) return STREAM_EAST_HTML;
      return await refreshed.promise;
    });
    await catalog.listToday(freshSignal(), "streameast");
    advance(LISTING_FRESH_MS + 1);

    // The background render is still pending, yet the caller gets the stale games immediately.
    await expect(
      catalog.listToday(freshSignal(), "streameast"),
    ).resolves.toMatchObject([{ title }]);
    expect(callsFor(STREAMEAST_HOME)).toBe(2);

    title = "Bears vs Lions";
    refreshed.resolve(
      STREAM_EAST_HTML.replace("Bears vs Packers", "Bears vs Lions"),
    );
    await vi.waitFor(async () => {
      await expect(
        catalog.listToday(freshSignal(), "streameast"),
      ).resolves.toMatchObject([{ title }]);
    });
    expect(callsFor(STREAMEAST_HOME)).toBe(2);
  });

  it("waits for a fresh render once the listing is too old to serve", async () => {
    const { catalog, advance, callsFor } = cachedCatalog(both);
    await catalog.listToday(freshSignal(), "streameast");
    advance(LISTING_STALE_MAX_MS);
    await catalog.listToday(freshSignal(), "streameast");
    expect(callsFor(STREAMEAST_HOME)).toBe(2);
  });

  it("shares one in-flight render between concurrent callers", async () => {
    const page = Promise.withResolvers<string>();
    const { catalog, callsFor } = cachedCatalog(async (url) =>
      url === STREAMEAST_HOME ? await page.promise : TV_SPORTS_HTML,
    );
    const first = catalog.listToday(freshSignal(), "streameast");
    const second = catalog.listToday(freshSignal(), "streameast");
    page.resolve(STREAM_EAST_HTML);
    await expect(Promise.all([first, second])).resolves.toHaveLength(2);
    expect(callsFor(STREAMEAST_HOME)).toBe(1);
  });

  it("keeps a provider's cached games while another provider is still rendering", async () => {
    const tvPage = Promise.withResolvers<string>();
    let tvRenders = 0;
    const { catalog, advance } = cachedCatalog(async (url) => {
      if (url === STREAMEAST_HOME) return STREAM_EAST_HTML;
      tvRenders += 1;
      return tvRenders === 1 ? TV_SPORTS_HTML : await tvPage.promise;
    });
    await catalog.listToday(freshSignal());
    advance(LISTING_STALE_MAX_MS);
    // StreamEast must re-render (too old) and TVSportsLive hangs: a deadline returns StreamEast's
    // games without waiting on the other provider.
    const deadline = new AbortController();
    const listing = catalog.listToday(deadline.signal);
    await vi.waitFor(() => {
      expect(tvRenders).toBe(2);
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    deadline.abort(new DOMException("deadline", "TimeoutError"));
    await expect(listing).resolves.toMatchObject([{ provider: "streameast" }]);
    tvPage.resolve(TV_SPORTS_HTML);
  });

  it("serves the stale listing when its background refresh fails", async () => {
    let renders = 0;
    const { catalog, advance, callsFor } = cachedCatalog(async (url) => {
      if (url !== STREAMEAST_HOME) return TV_SPORTS_HTML;
      renders += 1;
      if (renders > 1) throw new Error("provider unavailable");
      return STREAM_EAST_HTML;
    });
    await catalog.listToday(freshSignal(), "streameast");
    advance(LISTING_FRESH_MS + 1);
    await expect(
      catalog.listToday(freshSignal(), "streameast"),
    ).resolves.toHaveLength(1);
    await vi.waitFor(() => {
      expect(callsFor(STREAMEAST_HOME)).toBe(2);
    });
    await expect(
      catalog.listToday(freshSignal(), "streameast"),
    ).resolves.toHaveLength(1);
  });

  it("refreshAll re-renders every provider and reports each outcome", async () => {
    const { catalog, callsFor } = cachedCatalog(async (url) => {
      if (url === TVSPORTSLIVE_HOME) throw new Error("cloudflare loop");
      return STREAM_EAST_HTML;
    });
    await catalog.listToday(freshSignal(), "streameast");
    const summary = await catalog.refreshAll();
    expect(summary).toEqual({
      streameast: { ok: true, events: 1, durationMs: 0 },
      tvsportslive: { ok: false, durationMs: 0 },
    });
    expect(callsFor(STREAMEAST_HOME)).toBe(2);
    // The refreshed listing is now fresh: the next request renders nothing.
    await catalog.listToday(freshSignal(), "streameast");
    expect(callsFor(STREAMEAST_HOME)).toBe(2);
  });
});
