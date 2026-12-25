import { describe, expect, test, vi } from "vitest";
import {
  RAIL_STATUS_CACHE_KEY,
  fetchHubFederatedSearch,
  fetchHubRailSnapshot,
  fetchHubRailStatus,
  type HubFetch,
} from "./hub-search.ts";

describe("fetchHubFederatedSearch", () => {
  test("queries Hub /api/v1/search with credentials: omit and validates response", async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const fakeFetch = vi.fn<HubFetch>(async (input, init) => {
      calls.push({ url: input, init });
      return Response.json({
        results: [
          {
            id: "AI-428",
            category: "Tracker",
            label: "AI-428 · Delivery reconcile-main",
            detail: "P1",
            href: "https://tracker.tailnet-1a49.ts.net/issues/AI-428",
            icon: "list-todo",
          },
        ],
        degradedSources: [],
      });
    });

    const controller = new AbortController();
    const res = await fetchHubFederatedSearch("  reconcile  ", {
      scope: "tracker",
      signal: controller.signal,
      fetch: fakeFetch,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      "https://hub.tailnet-1a49.ts.net/api/v1/search?q=reconcile&scope=tracker",
    );
    expect(calls[0]?.init?.credentials).toBe("omit");
    expect(calls[0]?.init?.signal).toBe(controller.signal);
    expect(res.results).toHaveLength(1);
    expect(res.results[0]?.id).toBe("AI-428");
  });

  test("returns empty results without fetching on blank query", async () => {
    const fakeFetch = vi.fn<HubFetch>();
    const res = await fetchHubFederatedSearch("   ", { fetch: fakeFetch });
    expect(res).toEqual({ results: [], degradedSources: [] });
    expect(fakeFetch).not.toHaveBeenCalled();
  });

  test("throws on non-2xx HTTP status or invalid payload", async () => {
    const failFetch = vi.fn<HubFetch>(
      async () => new Response("down", { status: 503 }),
    );
    await expect(
      fetchHubFederatedSearch("delivery", { fetch: failFetch }),
    ).rejects.toThrow("HTTP 503");
  });
});

describe("fetchHubRailStatus", () => {
  test("fetches rail status with credentials: omit and caches for 60s in sessionStorage", async () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    };
    let clock = 1_000_000;
    const fakeFetch = vi.fn<HubFetch>(async (_input, init) => {
      expect(init?.credentials).toBe("omit");
      return Response.json({
        consoles: {
          hub: { tone: "error", count: 2, label: "2 firing alerts" },
          delivery: { tone: "warning", count: 1 },
        },
      });
    });

    const first = await fetchHubRailStatus({
      fetch: fakeFetch,
      storage,
      now: () => clock,
    });
    expect(first["hub"]?.tone).toBe("error");
    expect(store.has(RAIL_STATUS_CACHE_KEY)).toBe(true);
    expect(fakeFetch).toHaveBeenCalledTimes(1);

    // Within 60s TTL: served from sessionStorage cache.
    clock += 30_000;
    const cached = await fetchHubRailStatus({
      fetch: fakeFetch,
      storage,
      now: () => clock,
    });
    expect(cached["delivery"]?.tone).toBe("warning");
    expect(fakeFetch).toHaveBeenCalledTimes(1);

    // Past 60s TTL: refreshes from Hub.
    clock += 40_000;
    await fetchHubRailStatus({ fetch: fakeFetch, storage, now: () => clock });
    expect(fakeFetch).toHaveBeenCalledTimes(2);

    // Saved in the future, after a clock change: refreshes too.
    clock -= 1;
    await fetchHubRailStatus({ fetch: fakeFetch, storage, now: () => clock });
    expect(fakeFetch).toHaveBeenCalledTimes(3);
  });

  test("reads hidden consoles from Hub and its cache, and none from an older Hub", async () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    };
    const hiding = vi.fn<HubFetch>(async () =>
      Response.json({ consoles: {}, hiddenConsoles: ["agents"] }),
    );
    const options = { fetch: hiding, storage, now: () => 1_000_000 };
    expect(await fetchHubRailSnapshot(options)).toMatchObject({
      hiddenConsoles: ["agents"],
    });
    expect(await fetchHubRailSnapshot(options)).toMatchObject({
      hiddenConsoles: ["agents"],
    });
    expect(hiding).toHaveBeenCalledTimes(1);

    const older = await fetchHubRailSnapshot({
      fetch: async () => Response.json({ consoles: {} }),
      storage: null,
    });
    expect(older).toEqual({ consoles: {} });
    const failing = await fetchHubRailSnapshot({
      fetch: async () => new Response("down", { status: 503 }),
      storage: null,
    });
    expect(failing).toBeNull();
  });

  test("gives up on a Hub that does not answer in time", async () => {
    const hanging = vi.fn<HubFetch>(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("Timed out", "TimeoutError"));
          });
        }),
    );
    expect(
      await fetchHubRailSnapshot({
        fetch: hanging,
        storage: null,
        timeoutMs: 10,
      }),
    ).toBeNull();
  });

  test("degrades silently to empty map when Hub is offline", async () => {
    const offlineFetch = vi.fn<HubFetch>(async () => {
      throw new TypeError("network down");
    });
    const res = await fetchHubRailStatus({
      fetch: offlineFetch,
      storage: null,
    });
    expect(res).toEqual({});
  });
});
