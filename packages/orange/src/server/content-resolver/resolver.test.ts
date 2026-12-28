import { describe, expect, test } from "vitest";
import { createLiveContentResolver } from "./index.ts";
import {
  createFakeSafeFetch,
  link,
  makeComment,
  makeStory,
  type FakePage,
} from "./testing.ts";

const ARTICLE = "The scheduler now steals work between cores. ".repeat(10);
const STORY_URL = "https://www.nytimes.com/2026/01/02/story.html";
const GIFT_URL = `${STORY_URL}?unlocked_article_code=abc`;
const WAYBACK_API = `https://archive.org/wayback/available?url=${encodeURIComponent(STORY_URL)}`;
const SNAPSHOT_URL = `https://web.archive.org/web/2026/${STORY_URL}`;
const RAW_SNAPSHOT_URL = `https://web.archive.org/web/2026id_/${STORY_URL}`;

function page(text: string): FakePage {
  return {
    body: `<html><head><title>Real title</title></head><body><nav>Menu</nav><article><p>${text}</p></article></body></html>`,
  };
}

const paywalled: FakePage = { ...page("Subscribe to continue"), status: 403 };
const waybackHit: FakePage = {
  body: JSON.stringify({
    archived_snapshots: {
      closest: {
        available: true,
        url: SNAPSHOT_URL.replace("https:", "http:"),
      },
    },
  }),
};

async function resolvePaywalled(pages: Readonly<Record<string, FakePage>>) {
  const { safeFetch, calls } = createFakeSafeFetch({
    [STORY_URL]: paywalled,
    ...pages,
  });
  const result = await createLiveContentResolver({ safeFetch }).resolveStory({
    story: makeStory({ url: STORY_URL, domain: "nytimes.com" }),
    comments: [makeComment(7, [link(GIFT_URL)])],
  });
  return { result, calls };
}

describe("article resolution", () => {
  test("extracts a readable article directly", async () => {
    const story = makeStory();
    const { safeFetch, calls } = createFakeSafeFetch({
      "https://blog.example.com/post": page(ARTICLE),
    });
    const result = await createLiveContentResolver({ safeFetch }).resolveStory({
      story,
      comments: [makeComment(1, [{ type: "text", value: "Nice write-up" }])],
    });
    expect(result).toMatchObject({
      contentSource: "direct",
      canonicalUrl: story.url,
      extractedTitle: "Real title",
      commentScanCount: 1,
    });
    expect(result.excerpt).toContain("Title: Compiler notes");
    expect(result.excerpt).toContain("- bob: Nice write-up");
    expect(result.excerpt).toContain("steals work between cores");
    expect(result.excerpt).not.toContain("Menu");
    expect(calls).toEqual([story.url]);
  });

  test("tries the gift link before Wayback", async () => {
    const { result, calls } = await resolvePaywalled({
      [GIFT_URL]: page(ARTICLE),
      [WAYBACK_API]: waybackHit,
      [RAW_SNAPSHOT_URL]: page(ARTICLE),
    });
    expect(result.contentSource).toBe("gift_link");
    expect(calls).toEqual([STORY_URL, GIFT_URL]);
  });

  test("uses Wayback when the gift link is still paywalled", async () => {
    const { result, calls } = await resolvePaywalled({
      [GIFT_URL]: page(`Subscribe to continue. ${ARTICLE}`),
      [WAYBACK_API]: waybackHit,
      [RAW_SNAPSHOT_URL]: page(ARTICLE),
    });
    expect(result.contentSource).toBe("wayback");
    expect(calls).toEqual([STORY_URL, GIFT_URL, WAYBACK_API, RAW_SNAPSHOT_URL]);
    expect(result.mirrors.map((mirror) => mirror.kind)).toEqual([
      "gift",
      "wayback",
    ]);
  });

  test("falls back to Hacker News text when nothing is readable", async () => {
    const { result } = await resolvePaywalled({});
    expect(result.contentSource).toBe("hn_only");
    expect(result.excerpt).toContain("Title: Compiler notes");
    expect(result.excerpt).not.toContain("Article Content");
  });

  test("fetches nothing when article fetching is off", async () => {
    const { safeFetch, calls } = createFakeSafeFetch({});
    const result = await createLiveContentResolver({ safeFetch }).resolveStory({
      story: makeStory({ url: "https://x.com/alice/status/123" }),
      comments: [makeComment(1, [link("https://archive.ph/AbCd1")])],
      allowArticleFetch: false,
    });
    expect(calls).toEqual([]);
    expect(result.contentSource).toBe("hn_only");
    expect(result.mirrors.map((mirror) => mirror.kind)).toEqual([
      "archive",
      "fxtwitter",
      "vxtwitter",
    ]);
  });

  test("caps the excerpt at 6000 characters", async () => {
    const { safeFetch } = createFakeSafeFetch({
      "https://blog.example.com/post": page("😀 word ".repeat(3000)),
    });
    const resolver = createLiveContentResolver({ safeFetch });
    const longText = "x".repeat(9000);
    const fromArticle = await resolver.resolveStory({ story: makeStory() });
    const fromPost = await resolver.resolveStory({
      story: makeStory({
        url: null,
        textBlocks: [{ type: "pre", value: longText }],
      }),
    });
    expect(fromArticle.contentSource).toBe("direct");
    expect(fromArticle.excerpt.length).toBeGreaterThan(5990);
    expect(fromArticle.excerpt.length).toBeLessThanOrEqual(6000);
    expect(fromArticle.excerpt.isWellFormed()).toBe(true);
    expect(fromPost.excerpt).toHaveLength(6000);
  });
});
