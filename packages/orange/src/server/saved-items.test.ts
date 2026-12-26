import { expect, test, vi } from "vitest";
import { createFixtureHnUpstream } from "./hn-upstream/fixture.ts";
import { createLiveHnUpstream } from "./hn-upstream/live.ts";
import { loadSavedItems } from "./saved-items.ts";
import { MemoryHnStore } from "./store-memory.ts";

const STORY_ID = 40_001_001;
const GONE_ID = 999_999_999;

test("synced favorites get titles once, and unknown items stay listed", async () => {
  const store = new MemoryHnStore();
  const upstream = createFixtureHnUpstream();
  const story = await upstream.getItemDetail(STORY_ID);
  const comment = story?.comments[0];
  if (story === null || comment === undefined) throw new Error("No fixture");
  const lookup = vi.spyOn(upstream, "getItemSummaries");
  await store.mergeSyncedFavorites("a", [STORY_ID, comment.id, GONE_ID]);

  const items = await loadSavedItems({ store, upstream }, "a", undefined);
  expect(items.map((item) => item.itemId)).toEqual(
    [STORY_ID, comment.id, GONE_ID].toSorted((a, b) => b - a),
  );
  const byId = new Map(items.map((item) => [item.itemId, item]));
  expect(byId.get(STORY_ID)).toMatchObject({
    titleSnapshot: story.title,
    authorSnapshot: story.by,
    excerptSnapshot: null,
  });
  expect(byId.get(comment.id)).toMatchObject({
    titleSnapshot: story.title,
    urlSnapshot: null,
    authorSnapshot: comment.by,
    excerptSnapshot: expect.stringMatching(/\w/u),
  });
  expect(byId.get(GONE_ID)?.titleSnapshot).toBeNull();

  await loadSavedItems({ store, upstream }, "a", undefined);
  expect(lookup).toHaveBeenLastCalledWith([GONE_ID]);
});

test("a failed lookup still lists the items", async () => {
  const store = new MemoryHnStore();
  const upstream = createFixtureHnUpstream();
  vi.spyOn(upstream, "getItemSummaries").mockRejectedValue(new Error("down"));
  vi.spyOn(console, "warn").mockReturnValue();
  await store.mergeSyncedFavorites("a", [STORY_ID]);
  await expect(
    loadSavedItems({ store, upstream }, "a", undefined),
  ).resolves.toHaveLength(1);
});

test("live lookups ask Algolia for many IDs at once", async () => {
  const requests: string[] = [];
  const fetchImpl: typeof fetch = Object.assign(
    (input: string | URL | Request) => {
      requests.push(input instanceof Request ? input.url : String(input));
      return Promise.resolve(
        Response.json({
          hits: [
            {
              objectID: "2",
              author: "alice",
              created_at_i: 1,
              story_id: 1,
              story_title: "A story",
              comment_text: "It&#x27;s <i>good</i><p>really",
              _tags: ["comment"],
            },
          ],
          nbHits: 1,
          page: 0,
          nbPages: 1,
        }),
      );
    },
    { preconnect: (): void => undefined },
  );
  const upstream = createLiveHnUpstream({ fetchImpl });
  await expect(upstream.getItemSummaries([1, 2])).resolves.toEqual([
    {
      id: 2,
      title: "A story",
      url: null,
      by: "alice",
      excerpt: "It's good really",
      storyId: 1,
    },
  ]);
  expect(requests).toHaveLength(1);
  expect(new URL(requests[0] ?? "").searchParams.get("filters")).toBe(
    "objectID:1 OR objectID:2",
  );
});
