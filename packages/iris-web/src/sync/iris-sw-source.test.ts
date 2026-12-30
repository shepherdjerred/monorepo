import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { renderIrisServiceWorker } from "#src/sync/iris-sw-source.ts";

type SwListener = (event: Record<string, unknown>) => void;

type FakeCache = {
  readonly entries: Map<string, Response>;
  readonly match: (req: string | Request) => Promise<Response | undefined>;
  readonly put: (req: string | Request, res: Response) => Promise<void>;
  readonly addAll: (urls: readonly string[]) => Promise<void>;
};

function cacheKeyOf(req: string | Request): string {
  return typeof req === "string" ? req : new URL(req.url).pathname;
}

function createSwHarness(
  source: string,
  fetchImpl: (input: string | Request) => Promise<Response>,
) {
  const listeners = new Map<string, SwListener>();
  const cacheMap = new Map<string, FakeCache>();
  const showNotification = vi.fn(() => Promise.resolve());
  const setAppBadge = vi.fn(() => Promise.resolve());
  const clearAppBadge = vi.fn(() => Promise.resolve());

  const getOrCreateCache = (name: string): FakeCache => {
    const existing = cacheMap.get(name);
    if (existing !== undefined) return existing;
    const entries = new Map<string, Response>();
    const fake: FakeCache = {
      entries,
      match: (req) => Promise.resolve(entries.get(cacheKeyOf(req))),
      put: (req, res) => {
        entries.set(cacheKeyOf(req), res);
        return Promise.resolve();
      },
      addAll: (urls) => {
        for (const u of urls) entries.set(u, new Response(`precached:${u}`));
        return Promise.resolve();
      },
    };
    cacheMap.set(name, fake);
    return fake;
  };

  const fakeCaches = {
    open: (name: string) => Promise.resolve(getOrCreateCache(name)),
    keys: () => Promise.resolve([...cacheMap.keys()]),
    delete: (name: string) => Promise.resolve(cacheMap.delete(name)),
    match: (req: string | Request) => {
      const key = cacheKeyOf(req);
      for (const cache of cacheMap.values()) {
        const hit = cache.entries.get(key);
        if (hit !== undefined) return Promise.resolve(hit);
      }
      return Promise.resolve(undefined);
    },
  };

  const fakeSelf = {
    location: { origin: "https://iris.example.ts.net" },
    registration: { showNotification, setAppBadge, clearAppBadge },
    clients: {
      claim: vi.fn(() => Promise.resolve()),
      matchAll: vi.fn(() => Promise.resolve([])),
      openWindow: vi.fn(() => Promise.resolve()),
    },
    skipWaiting: vi.fn(() => Promise.resolve()),
    addEventListener: (type: string, fn: SwListener) => {
      listeners.set(type, fn);
    },
  };

  runInNewContext(source, {
    self: fakeSelf,
    caches: fakeCaches,
    fetch: fetchImpl,
    URL,
    Response,
  });

  return {
    listeners,
    cacheMap,
    showNotification,
    setAppBadge,
    clearAppBadge,
    getOrCreateCache,
  };
}

describe("renderIrisServiceWorker", () => {
  it("merges and deduplicates extra precache URLs while rejecting cross-origin entries", () => {
    const sw = renderIrisServiceWorker("abc123", [
      "/assets/index-111.js",
      "assets/index-222.css",
      "/assets/index-111.js",
      "/",
      "https://evil.example/app.js",
      "//cdn.example/x.js",
    ]);

    expect(sw).toContain('const SHELL_CACHE = "iris-shell-abc123"');
    expect(sw).toContain('"/assets/index-111.js"');
    expect(sw).toContain('"/assets/index-222.css"');
    expect(sw).not.toContain("evil.example");
    expect(sw).not.toContain("cdn.example");
    expect(sw.match(/\/assets\/index-111\.js/gu)?.length).toBe(1);
  });

  it("serves SPA shell routes with stale-while-revalidate and refreshes cache in waitUntil", async () => {
    const sw = renderIrisServiceWorker("v42", ["/assets/index-42.js"]);
    let fetchCount = 0;
    const harness = createSwHarness(sw, () => {
      fetchCount += 1;
      return Promise.resolve(
        new Response(`<html>fresh-${String(fetchCount)}</html>`, {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
      );
    });

    const shellCache = harness.getOrCreateCache("iris-shell-v42");
    shellCache.entries.set("/", new Response("<html>cached-shell</html>"));

    const fetchHandler = harness.listeners.get("fetch");
    expect(fetchHandler).toBeDefined();

    let responsePromise: Promise<Response> | undefined;
    const waitPromises: Promise<unknown>[] = [];
    const navRequest = {
      method: "GET",
      mode: "navigate",
      url: "https://iris.example.ts.net/c/topic-123",
    };

    fetchHandler?.({
      request: navRequest,
      respondWith: (p: Promise<Response>) => {
        responsePromise = p;
      },
      waitUntil: (p: Promise<unknown>) => {
        waitPromises.push(p);
      },
    });

    const immediate = await responsePromise;
    expect(await immediate?.text()).toBe("<html>cached-shell</html>");
    expect(waitPromises.length).toBe(1);

    await Promise.all(waitPromises);
    expect(fetchCount).toBe(1);
    const updated = shellCache.entries.get("/");
    expect(await updated?.text()).toBe("<html>fresh-1</html>");
  });

  it("fetches and caches the SPA shell on cold navigation when cache is empty", async () => {
    const sw = renderIrisServiceWorker("cold1");
    const harness = createSwHarness(sw, () =>
      Promise.resolve(
        new Response("<html>network-shell</html>", { status: 200 }),
      ),
    );

    let responsePromise: Promise<Response> | undefined;
    harness.listeners.get("fetch")?.({
      request: {
        method: "GET",
        mode: "navigate",
        url: "https://iris.example.ts.net/library",
      },
      respondWith: (p: Promise<Response>) => {
        responsePromise = p;
      },
      waitUntil: () => {
        // No background wait needed in cold path.
      },
    });

    const res = await responsePromise;
    expect(await res?.text()).toBe("<html>network-shell</html>");
    const cached = harness.cacheMap.get("iris-shell-cold1")?.entries.get("/");
    expect(await cached?.text()).toBe("<html>network-shell</html>");
  });

  it("supports both Safari 18.4+ Declarative Web Push envelopes and legacy flat push payloads", async () => {
    const sw = renderIrisServiceWorker("push1");
    const harness = createSwHarness(sw, () =>
      Promise.resolve(new Response("ok")),
    );
    const pushHandler = harness.listeners.get("push");
    expect(pushHandler).toBeDefined();

    const waitDeclarative: Promise<unknown>[] = [];
    pushHandler?.({
      data: {
        text: () => "",
        json: () => ({
          web_push: 8030,
          notification: {
            title: "Approval needed",
            body: "Run deployment script",
            navigate: "/c/deploy-1",
            tag: "approval-1",
            app_badge: "3",
          },
        }),
      },
      waitUntil: (p: Promise<unknown>) => {
        waitDeclarative.push(p);
      },
    });
    await Promise.all(waitDeclarative);

    expect(harness.setAppBadge).toHaveBeenCalledWith(3);
    expect(harness.showNotification).toHaveBeenCalledWith("Approval needed", {
      body: "Run deployment script",
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      tag: "approval-1",
      data: { url: "/c/deploy-1" },
    });

    const waitLegacy: Promise<unknown>[] = [];
    pushHandler?.({
      data: {
        text: () => "",
        json: () => ({
          title: "Iris reply",
          body: "Done checking cluster",
          url: "/brain",
          tag: "reply-9",
          badge: 0,
        }),
      },
      waitUntil: (p: Promise<unknown>) => {
        waitLegacy.push(p);
      },
    });
    await Promise.all(waitLegacy);

    expect(harness.clearAppBadge).toHaveBeenCalledTimes(1);
    expect(harness.showNotification).toHaveBeenCalledWith("Iris reply", {
      body: "Done checking cluster",
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      tag: "reply-9",
      data: { url: "/brain" },
    });
  });
});
