import { describe, expect, test } from "vitest";
import { createFixtureHnUpstream } from "@shepherdjerred/orange/server/hn-upstream/fixture.ts";
import { EMPTY_VIEWER_OVERLAY } from "@shepherdjerred/orange/server/hydration.ts";
import { loadUserReplies, loadUserThreads } from "./user-threads.ts";

describe("user-threads", () => {
  test("loads user comment threads with nested replies and newest-first replies inbox", async () => {
    const upstream = createFixtureHnUpstream();
    const storyId = upstream.addStory(
      "alice",
      "Test Story",
      undefined,
      "hello",
    );
    const c1 = upstream.addComment(storyId, "bob", "First reply to alice");
    const c2 = upstream.addComment(c1, "alice", "Alice responds to bob");
    const c3 = upstream.addComment(c2, "charlie", "Charlie replies to alice");

    const threads = await loadUserThreads({
      upstream,
      username: "alice",
      loadOverlay: () => Promise.resolve(EMPTY_VIEWER_OVERLAY),
    });
    const aliceThread = threads.find((t) => t.comment.id === c2);
    expect(aliceThread).toBeDefined();
    expect(aliceThread?.storyId).toBe(storyId);
    expect(aliceThread?.parentId).toBe(c1);
    expect(aliceThread?.comment.children.map((child) => child.id)).toContain(
      c3,
    );

    const replies = await loadUserReplies({
      upstream,
      username: "alice",
      loadOverlay: () => Promise.resolve(EMPTY_VIEWER_OVERLAY),
    });
    const replyIds = replies.map((r) => r.reply.id);
    expect(replyIds).toContain(c1);
    expect(replyIds).toContain(c3);
    const charlieReply = replies.find((r) => r.reply.id === c3);
    expect(charlieReply?.parentKind).toBe("comment");
    expect(charlieReply?.parentExcerpt).toContain("Alice responds to bob");
  });
});
