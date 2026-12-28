import { describe, expect, test } from "vitest";
import { createFakeSafeFetch } from "./testing.ts";
import { resolveXStatus } from "./x-resolver.ts";

const STATUS_URL = "https://x.com/alice/status/123";
const FX_URL = "https://api.fxtwitter.com/alice/status/123";
const VX_URL = "https://api.vxtwitter.com/alice/status/123";
const OEMBED_URL = `https://publish.twitter.com/oembed?url=${encodeURIComponent(STATUS_URL)}&omit_script=true`;

function json(value: unknown): { readonly body: string } {
  return { body: JSON.stringify(value) };
}

const vxPage = json({
  text: "From vx",
  user_name: "Alice",
  user_screen_name: "alice",
  likes: 7,
});

describe("resolveXStatus", () => {
  test("uses fxtwitter first", async () => {
    const photo = { altText: "A chart" };
    const { safeFetch, calls } = createFakeSafeFetch({
      [FX_URL]: json({
        code: 200,
        tweet: {
          text: "Hello",
          likes: 5,
          retweets: 2,
          replies: 1,
          replying_to: "Alice",
          author: { name: "Alice A", screen_name: "alice" },
          media: { all: [photo], photos: [photo] },
          quote: { text: "Original", author: { screen_name: "bob" } },
        },
      }),
      [VX_URL]: vxPage,
    });

    const result = await resolveXStatus(STATUS_URL, safeFetch);

    expect(calls).toEqual([FX_URL]);
    expect(result?.source).toBe("fxtwitter");
    expect(result?.tweetPreview).toMatchObject({
      authorName: "Alice A",
      authorHandle: "alice",
      text: "Hello",
      likes: 5,
      reposts: 2,
      replies: 1,
      hasMedia: true,
      mediaAlt: "A chart",
      isThread: true,
    });
    expect(result?.excerpt).toContain("Quoted @bob: Original");
  });

  test.each([
    ["is down", { body: "", status: 500 }],
    ["returns HTML", { body: "<html></html>" }],
    ["has no tweet", json({ code: 404, tweet: null })],
    ["has an empty tweet", json({ code: 200, tweet: { text: " " } })],
  ])("falls back to vxtwitter when fxtwitter %s", async (_, fxPage) => {
    const { safeFetch } = createFakeSafeFetch({
      [FX_URL]: fxPage,
      [VX_URL]: vxPage,
    });
    const result = await resolveXStatus(STATUS_URL, safeFetch);
    expect(result?.source).toBe("vxtwitter");
    expect(result?.tweetPreview).toMatchObject({ text: "From vx", likes: 7 });
  });

  test("falls back to oembed when both mirrors fail", async () => {
    const { safeFetch, calls } = createFakeSafeFetch({
      [OEMBED_URL]: json({
        author_name: "Alice",
        html: "<blockquote><p>Tom &amp; Jerry<br>again</p>&mdash; Alice</blockquote><script>x()</script>",
      }),
    });
    const result = await resolveXStatus(STATUS_URL, safeFetch);
    expect(calls).toEqual([FX_URL, VX_URL, OEMBED_URL]);
    expect(result?.source).toBe("x_oembed");
    expect(result?.tweetPreview).toMatchObject({
      text: "Tom & Jerry again",
      source: "oembed",
    });
  });

  test("still links to fxtwitter and vxtwitter when every source fails", async () => {
    const { safeFetch } = createFakeSafeFetch({});
    const result = await resolveXStatus(STATUS_URL, safeFetch);
    expect(result).toMatchObject({
      source: null,
      excerpt: "",
      tweetPreview: null,
    });
    expect(result?.mirrors).toContainEqual({
      kind: "fxtwitter",
      label: "fxtwitter",
      url: "https://fxtwitter.com/alice/status/123",
      sourceCommentId: null,
    });
    expect(result?.mirrors).toContainEqual({
      kind: "vxtwitter",
      label: "vxtwitter",
      url: "https://vxtwitter.com/alice/status/123",
      sourceCommentId: null,
    });
  });

  test("never cuts an emoji in half when shortening long posts", async () => {
    const { safeFetch } = createFakeSafeFetch({
      [FX_URL]: json({ tweet: { text: `${"a".repeat(1999)}😀 tail` } }),
    });
    const result = await resolveXStatus(STATUS_URL, safeFetch);
    expect(result?.tweetPreview?.text).toBe("a".repeat(1999));
  });

  test.each([
    "https://x.com/alice",
    "https://x.com/search?q=/alice/status/123",
    "https://notx.com/alice/status/123",
    "https://x.com.evil.test/alice/status/123",
    "not a url",
  ])("ignores %s", async (url) => {
    const { safeFetch, calls } = createFakeSafeFetch({});
    expect(await resolveXStatus(url, safeFetch)).toBeNull();
    expect(calls).toEqual([]);
  });

  test.each([
    "https://twitter.com/alice/status/123?s=20",
    "https://www.x.com/alice/status/123/photo/1",
    "http://mobile.twitter.com/alice/statuses/123",
  ])("recognises %s", async (url) => {
    const { safeFetch } = createFakeSafeFetch({ [FX_URL]: vxPage });
    const result = await resolveXStatus(url, safeFetch);
    expect(result?.mirrors[0]?.url).toBe(
      "https://fxtwitter.com/alice/status/123",
    );
  });
});
