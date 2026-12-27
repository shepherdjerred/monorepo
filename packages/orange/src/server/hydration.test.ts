import { describe, expect, test } from "vitest";
import type { UserNoteDto } from "@shepherdjerred/orange/shared/types.ts";
import type {
  UpstreamComment,
  UpstreamItemDetail,
  UpstreamSearchHit,
  UpstreamStory,
} from "./hn-upstream/types.ts";
import {
  collectItemIds,
  collectItemUsernames,
  EMPTY_VIEWER_OVERLAY,
  hydrateChronoStories,
  hydrateItemDetail,
  hydrateSearchHits,
  hydrateStories,
  maxCommentIdInTree,
} from "./hydration.ts";
import type {
  StoryRankRecord,
  StoryVisitRecord,
  ViewerOverlay,
} from "./store-types.ts";

function makeStory(overrides: Partial<UpstreamStory> = {}): UpstreamStory {
  return {
    id: 1001,
    title: "Rust Compiler Architecture Notes",
    url: "https://blog.example.com/rust",
    domain: "blog.example.com",
    by: "Alice",
    score: 120,
    descendants: 42,
    time: 1_730_000_000,
    itemType: "story",
    dead: false,
    textBlocks: [],
    ...overrides,
  };
}

function makeComment(
  overrides: Partial<UpstreamComment> = {},
): UpstreamComment {
  return {
    id: 2001,
    parentId: 1001,
    by: "bob",
    time: 1_730_000_100,
    blocks: [{ type: "paragraph", children: [{ type: "text", value: "hi" }] }],
    deleted: false,
    dead: false,
    children: [],
    ...overrides,
  };
}

describe("story and chrono hydration", () => {
  test("hydrateStories attaches notes, visits, deltas, flags, bestRank, and mute filters", () => {
    const aliceNote: UserNoteDto = {
      id: "note-1",
      targetUsername: "Alice",
      note: "systems author",
      tag: "rust",
      color: "AMBER",
      muted: false,
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const mutedNote: UserNoteDto = {
      id: "note-2",
      targetUsername: "noisy",
      note: "spam",
      tag: null,
      color: "GRAY",
      muted: true,
      updatedAt: "2026-01-01T00:00:00.000Z",
    };

    const overlay: ViewerOverlay = {
      notesByUsernameLower: new Map<string, UserNoteDto>([
        ["alice", aliceNote],
        ["noisy", mutedNote],
      ]),
      visitsByItemId: new Map([
        [
          1001,
          {
            accountId: "acc-1",
            itemId: 1001,
            lastVisitedAt: new Date("2026-01-01T00:00:00.000Z"),
            lastCommentCount: 30,
            maxSeenCommentId: 2010,
            visitedCount: 2,
          },
        ],
        [
          1002,
          {
            accountId: "acc-1",
            itemId: 1002,
            lastVisitedAt: new Date("2026-01-01T00:00:00.000Z"),
            lastCommentCount: 50,
            maxSeenCommentId: 2020,
            visitedCount: 1,
          },
        ],
      ]),
      upvotedIds: new Set([1001]),
      bookmarkedIds: new Set([1001]),
      favoritedIds: new Set([1002]),
      hiddenIds: new Set([1003]),
      muteFilters: [
        {
          id: "f-1",
          kind: "DOMAIN",
          pattern: "example.com",
          createdAt: "2026-01-01T00:00:00.000Z",
        },
        {
          id: "f-2",
          kind: "KEYWORD",
          pattern: "crypto",
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    };

    const noisyStory = makeStory({
      id: 1003,
      title: "Clean Story by Muted Author",
      url: "https://clean.dev/post",
      domain: "clean.dev",
      by: "NOISY",
      descendants: 10,
    });
    const stories: UpstreamStory[] = [
      makeStory({ id: 1001, descendants: 42 }),
      makeStory({
        id: 1002,
        title: "New Crypto Exchange Launch",
        url: "https://other.org/post",
        domain: "other.org",
        by: "carol",
        descendants: 40,
      }),
      noisyStory,
    ];

    const bestRanks = new Map<number, number>([
      [1001, 2],
      [1003, 14],
    ]);

    const hydrated = hydrateStories(stories, overlay, 30, {
      bestRanks,
      dimMutedSubmissions: true,
    });

    expect(hydrated[0]).toMatchObject({
      id: 1001,
      rank: 31,
      bestRank: 2,
      upvoted: true,
      bookmarked: true,
      favorited: false,
      hidden: false,
      visited: true,
      newCommentsCount: 12,
      filteredReason: "domain:example.com",
      authorNote: aliceNote,
    });

    expect(hydrated[1]).toMatchObject({
      id: 1002,
      rank: 32,
      bestRank: null,
      visited: true,
      newCommentsCount: 0,
      favorited: true,
      filteredReason: "keyword:crypto",
      authorNote: null,
    });

    expect(hydrated[2]).toMatchObject({
      id: 1003,
      rank: 33,
      bestRank: 14,
      hidden: true,
      filteredReason: "muted-user:NOISY",
      authorNote: mutedNote,
    });

    const undimmed = hydrateStories([noisyStory], overlay, null, {
      dimMutedSubmissions: false,
    });
    expect(undimmed[0]?.rank).toBeNull();
    expect(undimmed[0]?.filteredReason).toBeNull();
  });

  test("hydrateStories matches github.com/org domain filter prefix and supports Map 4th arg", () => {
    const overlay: ViewerOverlay = {
      ...EMPTY_VIEWER_OVERLAY,
      muteFilters: [
        {
          id: "f-gh",
          kind: "DOMAIN",
          pattern: "github.com",
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    };
    const result = hydrateStories(
      [makeStory({ id: 1001, domain: "github.com/rust-lang" })],
      overlay,
      0,
      new Map([[1001, 4]]),
    );
    expect(result[0]?.filteredReason).toBe("domain:github.com");
    expect(result[0]?.bestRank).toBe(4);
  });

  test("hydrateChronoStories converts StoryRankRecord items with overlay", () => {
    const record: StoryRankRecord = {
      itemId: 5001,
      title: "SQLite Internals",
      url: "https://sqlite.org/internals",
      domain: "sqlite.org",
      by: "drh",
      storyTime: new Date("2026-02-01T12:00:00.000Z"),
      bestRank: 3,
      currentRank: 7,
      score: 350,
      descendants: 95,
      firstSeenAt: new Date("2026-02-01T12:05:00.000Z"),
      lastSeenAt: new Date("2026-02-01T13:00:00.000Z"),
      frontPageAt: null,
    };
    const overlay: ViewerOverlay = {
      ...EMPTY_VIEWER_OVERLAY,
      upvotedIds: new Set([5001]),
      visitsByItemId: new Map([
        [
          5001,
          {
            accountId: "acc-1",
            itemId: 5001,
            lastVisitedAt: new Date("2026-02-01T12:30:00.000Z"),
            lastCommentCount: 80,
            maxSeenCommentId: 9000,
            visitedCount: 1,
          },
        ],
      ]),
    };

    const [item] = hydrateChronoStories([record], overlay);
    expect(item).toMatchObject({
      id: 5001,
      rank: 7,
      bestRank: 3,
      time: Math.floor(record.storyTime.getTime() / 1000),
      upvoted: true,
      visited: true,
      newCommentsCount: 15,
    });
  });
});

describe("item detail and search hydration", () => {
  test("hydrateItemDetail computes depths, descendant counts, OP badge, and new comments in tree order", () => {
    const detail: UpstreamItemDetail = {
      id: 1001,
      title: "Show HN: Minimal HN",
      url: "https://example.org",
      domain: "example.org",
      by: "Alice",
      score: 150,
      descendants: 4,
      time: 1_730_000_000,
      itemType: "story",
      parentId: null,
      storyId: null,
      storyTitle: null,
      textBlocks: [],
      source: "fixture",
      comments: [
        makeComment({
          id: 2001,
          parentId: 1001,
          by: "bob",
          time: 1_730_000_100,
          children: [
            makeComment({
              id: 2002,
              parentId: 2001,
              by: "alice",
              time: 1_730_000_200,
              children: [
                makeComment({
                  id: 2005,
                  parentId: 2002,
                  by: "dave",
                  time: 1_730_000_500,
                }),
              ],
            }),
            makeComment({
              id: 2006,
              parentId: 2001,
              by: null,
              time: 1_730_000_600,
              deleted: true,
              blocks: [],
            }),
          ],
        }),
        makeComment({
          id: 2003,
          parentId: 1001,
          by: "carol",
          time: 1_730_000_900,
        }),
      ],
    };

    const previousVisit: StoryVisitRecord = {
      accountId: "acc-1",
      itemId: 1001,
      lastVisitedAt: new Date(1_730_000_400 * 1000),
      lastCommentCount: 2,
      maxSeenCommentId: 2004,
      visitedCount: 1,
    };

    const overlay: ViewerOverlay = {
      ...EMPTY_VIEWER_OVERLAY,
      upvotedIds: new Set([1001, 2002]),
      favoritedIds: new Set([2005]),
      notesByUsernameLower: new Map<string, UserNoteDto>([
        [
          "bob",
          {
            id: "n-bob",
            targetUsername: "bob",
            note: "helpful",
            tag: "core",
            color: "BLUE",
            muted: false,
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      ]),
    };

    const hydrated = hydrateItemDetail(detail, overlay, previousVisit);

    expect(hydrated.upvoted).toBe(true);
    expect(hydrated.previousVisit).toEqual({
      lastVisitedAt: previousVisit.lastVisitedAt.toISOString(),
      lastCommentCount: 2,
      maxSeenCommentId: 2004,
    });
    expect(hydrated.newCommentIds).toEqual([2005, 2003]);

    const root0 = hydrated.comments[0];
    expect(root0).toBeDefined();
    if (root0 === undefined) return;
    expect(root0.depth).toBe(0);
    expect(root0.descendantCount).toBe(3);
    expect(root0.isOp).toBe(false);
    expect(root0.isNewSinceLastVisit).toBe(false);
    expect(root0.authorNote?.tag).toBe("core");

    const opChild = root0.children[0];
    expect(opChild).toBeDefined();
    if (opChild === undefined) return;
    expect(opChild.depth).toBe(1);
    expect(opChild.descendantCount).toBe(1);
    expect(opChild.isOp).toBe(true);
    expect(opChild.upvoted).toBe(true);

    const grandChild = opChild.children[0];
    expect(grandChild).toBeDefined();
    if (grandChild === undefined) return;
    expect(grandChild.depth).toBe(2);
    expect(grandChild.descendantCount).toBe(0);
    expect(grandChild.isNewSinceLastVisit).toBe(true);
    expect(grandChild.favorited).toBe(true);

    expect(hydrated.comments[1]?.isNewSinceLastVisit).toBe(true);
    expect(collectItemUsernames(detail).sort()).toEqual([
      "Alice",
      "alice",
      "bob",
      "carol",
      "dave",
    ]);
    expect(collectItemIds(detail).sort((a, b) => a - b)).toEqual([
      1001, 2001, 2002, 2003, 2005, 2006,
    ]);
    expect(maxCommentIdInTree(detail.comments)).toBe(2006);
  });

  test("hydrateSearchHits attaches author notes", () => {
    const hits: UpstreamSearchHit[] = [
      {
        id: 1001,
        kind: "story",
        title: "Test",
        storyId: 1001,
        storyTitle: "Test",
        url: null,
        domain: null,
        by: "PG",
        points: 100,
        numComments: 10,
        time: 1_730_000_000,
        commentBlocks: [],
      },
    ];
    const note: UserNoteDto = {
      id: "n-pg",
      targetUsername: "pg",
      note: "founder",
      tag: "yc",
      color: "GREEN",
      muted: false,
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const overlay: ViewerOverlay = {
      ...EMPTY_VIEWER_OVERLAY,
      notesByUsernameLower: new Map<string, UserNoteDto>([["pg", note]]),
    };
    const result = hydrateSearchHits(hits, overlay);
    expect(result[0]?.authorNote).toEqual(note);
  });
});
