import { expect, test } from "vitest";
import { warmFrontPageThreads } from "./warm-threads.ts";

test("warms every front-page thread, two at a time", async () => {
  const ids = Array.from({ length: 30 }, (_, index) => index + 1);
  const warmed: number[] = [];
  let running = 0;
  let most = 0;
  await warmFrontPageThreads({
    getTopStoryIds: (limit) => Promise.resolve(ids.slice(0, limit)),
    refreshItemCache: async (id) => {
      running += 1;
      most = Math.max(most, running);
      await Promise.resolve();
      warmed.push(id);
      running -= 1;
    },
  });
  expect(warmed.toSorted((a, b) => a - b)).toEqual(ids);
  expect(most).toBe(2);
});

test("does nothing when the front page cannot be read", async () => {
  await expect(
    warmFrontPageThreads({
      getTopStoryIds: () => Promise.reject(new Error("down")),
      refreshItemCache: () => Promise.reject(new Error("not expected")),
    }),
  ).resolves.toBeUndefined();
});
