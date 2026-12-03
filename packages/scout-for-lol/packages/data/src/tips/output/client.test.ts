import { describe, expect, test } from "vitest";
import {
  ChampionTipsLoadError,
  TIPS_CONTENT_ROOT,
  loadChampionTips,
  type ChampionTipsCache,
  type ChampionTipsFetcher,
} from "#src/tips/output/client.ts";
import { diskTipsFetcher } from "#src/tips/output/disk-fetcher.fixture.ts";

function stubFetch(respond: (url: string) => Response | Promise<Response>): {
  fetcher: ChampionTipsFetcher;
  urls: string[];
  signals: unknown[];
} {
  const urls: string[] = [];
  const signals: unknown[] = [];
  const fetcher: ChampionTipsFetcher = async (url, init) => {
    urls.push(url);
    signals.push(init.signal);
    return await respond(url);
  };
  return { fetcher, urls, signals };
}

async function ahriFile(): Promise<unknown> {
  const response = await diskTipsFetcher(
    `${TIPS_CONTENT_ROOT}/champions/Ahri.json`,
    { signal: null },
  );
  return await response.json();
}

describe("loadChampionTips", () => {
  test("fetches the champion's file from the content root with the caller's signal", async () => {
    const stub = stubFetch(async () => Response.json(await ahriFile()));
    const controller = new AbortController();
    const file = await loadChampionTips("Ahri", {
      signal: controller.signal,
      fetcher: stub.fetcher,
      cache: new Map(),
    });
    expect(file?.champion).toBe("Ahri");
    expect(file?.matchups.length).toBeGreaterThan(0);
    expect(stub.urls).toEqual(["/content/v1/tips/champions/Ahri.json"]);
    expect(stub.signals).toEqual([controller.signal]);
  });

  test("a champion with no file has no tips", async () => {
    const stub = stubFetch(() => new Response("nope", { status: 404 }));
    expect(
      await loadChampionTips("Syndra", {
        fetcher: stub.fetcher,
        cache: new Map(),
      }),
    ).toBeUndefined();
  });

  test("keeps answers, including no file, for the session", async () => {
    const cache: ChampionTipsCache = new Map();
    const stub = stubFetch(async (url) =>
      url.endsWith("/Ahri.json")
        ? Response.json(await ahriFile())
        : new Response("nope", { status: 404 }),
    );
    for (const key of ["Ahri", "Ahri", "Syndra", "Syndra"]) {
      await loadChampionTips(key, { fetcher: stub.fetcher, cache });
    }
    expect(stub.urls).toEqual([
      "/content/v1/tips/champions/Ahri.json",
      "/content/v1/tips/champions/Syndra.json",
    ]);
  });

  test("reports a failed download as a typed error and does not keep it", async () => {
    const cache: ChampionTipsCache = new Map();
    const stub = stubFetch(() => new Response("down", { status: 503 }));
    const load = loadChampionTips("Ahri", { fetcher: stub.fetcher, cache });
    await expect(load).rejects.toBeInstanceOf(ChampionTipsLoadError);
    await expect(load).rejects.toMatchObject({ status: 503 });
    expect(cache.size).toBe(0);
  });

  test("reports a network failure as a typed error", async () => {
    const load = loadChampionTips("Ahri", {
      fetcher: () => Promise.reject(new TypeError("Failed to fetch")),
      cache: new Map(),
    });
    await expect(load).rejects.toMatchObject({
      name: "ChampionTipsLoadError",
      status: 0,
    });
  });

  test("a connection that drops mid-body is a typed download error", async () => {
    const cache: ChampionTipsCache = new Map();
    const dropped = new Response(
      new ReadableStream({
        start(controller) {
          controller.error(new TypeError("network error"));
        },
      }),
      { status: 200 },
    );
    const load = loadChampionTips("Ahri", {
      fetcher: () => Promise.resolve(dropped),
      cache,
    });
    await expect(load).rejects.toMatchObject({
      name: "ChampionTipsLoadError",
      status: 0,
    });
    expect(cache.size).toBe(0);
  });

  test("an aborted request rethrows the abort", async () => {
    const controller = new AbortController();
    const reason = new Error("navigated away");
    controller.abort(reason);
    const load = loadChampionTips("Ahri", {
      signal: controller.signal,
      fetcher: () => Promise.reject(reason),
      cache: new Map(),
    });
    await expect(load).rejects.toBe(reason);
  });

  test("rejects a body that is not a tips file", async () => {
    const stub = stubFetch(() => Response.json({ champion: "Ahri" }));
    await expect(
      loadChampionTips("Ahri", { fetcher: stub.fetcher, cache: new Map() }),
    ).rejects.toThrow();
  });

  test("a file that holds another champion is a broken contract", async () => {
    const stub = stubFetch(async () => Response.json(await ahriFile()));
    const load = loadChampionTips("Zed", {
      fetcher: stub.fetcher,
      cache: new Map(),
    });
    await expect(load).rejects.toThrow("holds tips for Ahri, expected Zed");
    await expect(load).rejects.not.toBeInstanceOf(ChampionTipsLoadError);
  });

  test("encodes the key into the path", async () => {
    const stub = stubFetch(() => new Response("nope", { status: 404 }));
    await loadChampionTips("A b", { fetcher: stub.fetcher, cache: new Map() });
    expect(stub.urls).toEqual(["/content/v1/tips/champions/A%20b.json"]);
  });
});
