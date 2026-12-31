import { describe, expect, test } from "vitest";
import {
  isScrolledToBottom,
  PINNED_BOTTOM_SLACK_PX,
  stillPinned,
} from "#src/lib/pinned-scroll.ts";

const VIEWPORT = 800;
const DOCUMENT = 5000;

describe("isScrolledToBottom", () => {
  test("a page mounted part-way up is not pinned", () => {
    // The regression this exists for: the hook assumed pinned until a scroll
    // event proved otherwise, so a restored scroll position or a link into the
    // middle of a conversation was yanked to the bottom on the first token.
    expect(
      isScrolledToBottom({
        innerHeight: VIEWPORT,
        scrollY: 0,
        scrollHeight: DOCUMENT,
      }),
    ).toBe(false);
  });

  test("a page scrolled to the bottom is pinned", () => {
    expect(
      isScrolledToBottom({
        innerHeight: VIEWPORT,
        scrollY: DOCUMENT - VIEWPORT,
        scrollHeight: DOCUMENT,
      }),
    ).toBe(true);
  });

  test("within the slack still counts as the bottom", () => {
    // Following a stream should survive the last line or two of new content
    // arriving between the scroll event and the measurement.
    expect(
      isScrolledToBottom({
        innerHeight: VIEWPORT,
        scrollY: DOCUMENT - VIEWPORT - (PINNED_BOTTOM_SLACK_PX - 1),
        scrollHeight: DOCUMENT,
      }),
    ).toBe(true);
  });

  test("just beyond the slack does not", () => {
    expect(
      isScrolledToBottom({
        innerHeight: VIEWPORT,
        scrollY: DOCUMENT - VIEWPORT - (PINNED_BOTTOM_SLACK_PX + 1),
        scrollHeight: DOCUMENT,
      }),
    ).toBe(false);
  });

  test("a document shorter than the viewport is pinned", () => {
    // A conversation with one short answer never scrolls; it must still follow.
    expect(
      isScrolledToBottom({
        innerHeight: VIEWPORT,
        scrollY: 0,
        scrollHeight: 200,
      }),
    ).toBe(true);
  });
});

describe("stillPinned", () => {
  test.each([
    {
      name: "a small move up",
      pinned: true,
      from: 2200,
      to: 2190,
      stays: false,
    },
    {
      name: "growing after a move up",
      pinned: false,
      from: 2190,
      to: 2190,
      height: 3024,
      stays: false,
    },
    {
      name: "coming back down near the bottom",
      pinned: false,
      from: 1000,
      to: 2150,
      stays: true,
    },
    {
      name: "scrolling part of the way down",
      pinned: false,
      from: 1000,
      to: 1500,
      stays: false,
    },
    {
      name: "growing under a reader at the bottom",
      pinned: true,
      from: 2200,
      to: 2200,
      height: 3024,
      stays: true,
    },
    {
      name: "getting shorter",
      pinned: true,
      from: 2200,
      to: 1200,
      height: 2000,
      stays: true,
    },
    {
      name: "a page that now fits",
      pinned: false,
      from: 0,
      to: 0,
      height: 700,
      stays: true,
    },
  ])("$name", ({ pinned, from, to, height = 3000, stays }) => {
    const before = { innerHeight: 800, scrollY: from, scrollHeight: 3000 };
    const now = { innerHeight: 800, scrollY: to, scrollHeight: height };
    expect(stillPinned({ pinned, before, now })).toBe(stays);
  });
});
