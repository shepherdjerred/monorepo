import { expect, test, vi } from "vitest";
import { SearchPageCache } from "./page-cache.ts";

const page = { candidates: [], listingIds: ["one"], nextPage: null };

test("episodes asking the same question within ten minutes share one read", async () => {
  const cache = new SearchPageCache();
  const load = vi.fn(() => Promise.resolve(page));
  expect(await cache.read("a", 1000, load)).toEqual({
    ...page,
    observedAt: 1000,
  });
  expect(await cache.read("a", 600_000, load)).toMatchObject({
    observedAt: 1000,
  });
  expect(load).toHaveBeenCalledTimes(1);
  await cache.read("b", 600_000, load);
  expect(await cache.read("a", 601_001, load)).toMatchObject({
    observedAt: 601_001,
  });
  expect(load).toHaveBeenCalledTimes(3);
});

test("a failed read is not remembered", async () => {
  const cache = new SearchPageCache();
  await expect(
    cache.read("a", 0, () => Promise.reject(new Error("tracker down"))),
  ).rejects.toThrow("tracker down");
  expect(await cache.read("a", 1, () => Promise.resolve(page))).toMatchObject(
    page,
  );
});
