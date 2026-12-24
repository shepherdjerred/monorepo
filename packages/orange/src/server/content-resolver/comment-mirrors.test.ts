import { describe, expect, test } from "vitest";
import type { UpstreamComment } from "@shepherdjerred/orange/server/hn-upstream/types.ts";
import { harvestCommentMirrors } from "./comment-mirrors.ts";
import { link, makeComment } from "./testing.ts";

const STORY_URL = "https://www.nytimes.com/2026/01/02/story.html";
const GIFT_URL = `${STORY_URL}?unlocked_article_code=abc`;

function harvest(
  comments: readonly UpstreamComment[],
  storyUrl: string | null = STORY_URL,
) {
  return harvestCommentMirrors({ storyUrl, storyDomain: null, comments });
}

function harvestUrl(url: string, storyUrl = STORY_URL) {
  return harvest([makeComment(1, [link(url)])], storyUrl)[0]?.kind ?? null;
}

describe("gift links", () => {
  test.each([
    [GIFT_URL, STORY_URL],
    ["https://nyti.ms/3abc", STORY_URL],
    ["https://www.wsj.com/tech/a?st=xyz", "https://www.wsj.com/tech/a"],
    ["https://on.ft.com/a?gift=1", "https://www.ft.com/content/a"],
    ["https://news.example.co.uk/a?gift=1", "https://www.example.co.uk/a"],
  ])("accepts %s for %s", (url, storyUrl) => {
    expect(harvestUrl(url, storyUrl)).toBe("gift");
  });

  test.each([
    ["https://nytimes.com.evil.test/a?gift=1", STORY_URL],
    ["https://fakenytimes.com/a?gift=1", STORY_URL],
    ["https://nytimes.com@evil.test/a?gift=1", STORY_URL],
    ["https://www.wsj.com/a?st=xyz", STORY_URL],
    ["https://wapo.st/3abc", STORY_URL],
    ["https://evil.co.uk/a?gift=1", "https://www.example.co.uk/a"],
    ["https://evil.com.sg/a?gift=1", "https://www.example.com.sg/a"],
    ["https://evil.co.za/a?gift=1", "https://www.example.co.za/a"],
  ])("rejects %s for %s", (url, storyUrl) => {
    expect(harvestUrl(url, storyUrl)).toBeNull();
  });

  test("ignores the story's own link and tracking-only variants", () => {
    expect(harvestUrl(STORY_URL)).toBeNull();
    expect(harvestUrl(`${STORY_URL}?utm_source=hn`)).toBeNull();
    expect(harvestUrl(`${STORY_URL}?smid=url-share`)).toBeNull();
  });

  test("needs a story link to compare against", () => {
    expect(harvest([makeComment(1, [link(GIFT_URL)])], null)).toEqual([]);
  });
});

describe("archive links", () => {
  test.each([
    ["https://archive.ph/AbCd1", "archive"],
    ["https://archive.today/AbCd1", "archive"],
    [`https://web.archive.org/web/2026/${STORY_URL}`, "wayback"],
    ["https://web.archive.org/web/2026/https://other.example/post", null],
    ["https://archive.today/newest/https://other.example/post", null],
    ["https://archive.ph/", null],
    ["https://archive.ph.evil.test/AbCd1", null],
    ["https://notarchive.ph/AbCd1", null],
  ])("classifies %s as %s", (url, kind) => {
    expect(harvestUrl(url)).toBe(kind);
  });

  test("finds plain-text links without trailing punctuation", () => {
    const mirrors = harvest([
      makeComment(1, [
        { type: "text", value: "Unpaywalled (https://archive.ph/AbCd1)." },
      ]),
    ]);
    expect(mirrors.map((mirror) => mirror.url)).toEqual([
      "https://archive.ph/AbCd1",
    ]);
  });
});

describe("comment tree", () => {
  test("skips deleted and dead comments but reads their replies", () => {
    const reply = makeComment(3, [link("https://archive.ph/reply")]);
    const mirrors = harvest([
      makeComment(1, [link("https://archive.ph/deleted")], {
        deleted: true,
        children: [reply],
      }),
      makeComment(2, [link("https://archive.ph/dead")], { dead: true }),
    ]);
    expect(mirrors.map((mirror) => mirror.url)).toEqual([
      "https://archive.ph/reply",
    ]);
  });

  test("keeps the first comment that posted each link", () => {
    const nested = makeComment(2, [link(GIFT_URL)]);
    const mirrors = harvest([
      makeComment(1, [{ type: "italic", children: [link(GIFT_URL)] }], {
        children: [nested],
      }),
      makeComment(3, [link(GIFT_URL)]),
    ]);
    expect(mirrors).toEqual([
      { kind: "gift", label: "gift link", url: GIFT_URL, sourceCommentId: 1 },
    ]);
  });
});
