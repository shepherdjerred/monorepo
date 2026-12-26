import { expect, test } from "vitest";
import { createAlgoliaClient } from "./algolia.ts";

const ITEM_ID = 1;

/** Each request waits until `answer` gives it a title. */
function createHarness() {
  let nowMs = 0;
  const waiting: ((response: Response) => void)[] = [];
  let requests = 0;
  const client = createAlgoliaClient({
    now: () => nowMs,
    fetchImpl: Object.assign(
      () => {
        requests += 1;
        return new Promise<Response>((resolve) => {
          waiting.push(resolve);
        });
      },
      { preconnect: (): void => undefined },
    ),
  });
  return {
    client,
    requests: () => requests,
    advance: (ms: number) => {
      nowMs += ms;
    },
    answer: async (title: string | null) => {
      const resolve = waiting.shift();
      if (resolve === undefined) throw new Error("No request is waiting");
      resolve(
        title === null
          ? new Response(null, { status: 404 })
          : Response.json({
              id: ITEM_ID,
              type: "story",
              title,
              author: "alice",
              created_at_i: 1,
              points: 1,
              url: null,
              text: null,
              parent_id: null,
              story_id: null,
              children: [],
            }),
      );
      await Bun.sleep(0);
    },
    title: async () => {
      const item = await client.fetchAlgoliaItem(ITEM_ID);
      return item?.title;
    },
  };
}

test("an older thread is served at once while a new copy loads", async () => {
  const h = createHarness();
  const first = h.title();
  const shared = h.title();
  await h.answer("one");
  expect([await first, await shared]).toEqual(["one", "one"]);
  expect(h.requests()).toBe(1);

  h.advance(44_000);
  expect(await h.title()).toBe("one");
  expect(h.requests()).toBe(1);

  h.advance(2000);
  expect(await h.title()).toBe("one");
  expect(await h.title()).toBe("one");
  expect(h.requests()).toBe(2);
  await h.answer("two");
  expect(await h.title()).toBe("two");

  // Past ten minutes the reader waits for the current thread.
  h.advance(10 * 60_000);
  const late = h.title();
  await h.answer("three");
  expect(await late).toBe("three");
});

test("a write drops the copy and any request from before it", async () => {
  const h = createHarness();
  const before = h.title();
  h.client.invalidateItem(ITEM_ID);
  const after = h.title();
  await h.answer("before the write");
  await h.answer("after the write");
  await Promise.all([before, after]);
  expect(await h.title()).toBe("after the write");
  expect(h.requests()).toBe(2);
});

test("a missing item is looked up again after 45 seconds", async () => {
  const h = createHarness();
  const missing = h.title();
  await h.answer(null);
  expect(await missing).toBeUndefined();
  h.advance(46_000);
  const posted = h.title();
  await h.answer("posted");
  expect(await posted).toBe("posted");
});
