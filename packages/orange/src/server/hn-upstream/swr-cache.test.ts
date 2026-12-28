import { describe, expect, test } from "vitest";
import { createSwrCache } from "./swr-cache.ts";

describe("createSwrCache", () => {
  test("deduplicates concurrent misses and serves fresh hits from cache", async () => {
    let nowMs = 1000;
    let calls = 0;
    const cache = createSwrCache<string>({
      maxEntries: 10,
      freshMs: 60_000,
      staleMs: 300_000,
      now: () => nowMs,
    });

    const loader = async () => {
      calls += 1;
      await Promise.resolve();
      return `v${String(calls)}`;
    };

    const [a, b] = await Promise.all([
      cache.getOrLoad("k1", loader),
      cache.getOrLoad("k1", loader),
    ]);
    expect(a).toBe("v1");
    expect(b).toBe("v1");
    expect(calls).toBe(1);

    nowMs += 30_000;
    expect(await cache.getOrLoad("k1", loader)).toBe("v1");
    expect(calls).toBe(1);

    // Stale hit returns cached value immediately and refreshes in background.
    nowMs += 40_000;
    expect(await cache.getOrLoad("k1", loader)).toBe("v1");
    await Promise.resolve();
    await Promise.resolve();
    expect(calls).toBe(2);
    expect(await cache.getOrLoad("k1", loader)).toBe("v2");
  });
});
