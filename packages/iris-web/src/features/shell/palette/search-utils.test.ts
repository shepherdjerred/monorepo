import { describe, expect, test } from "vitest";
import {
  cleanMarkdownSnippet,
  groupMessageHitsBySession,
  parseSnippetSegments,
} from "#src/features/shell/palette/search-utils.ts";

describe("cleanMarkdownSnippet", () => {
  test("strips bold, headings, backticks, links, and bullets while preserving markers", () => {
    const raw =
      '## **Why it fits:** - **"\u{E000}legal\u{E001} \u{E000}issue\u{E001}"** via [LegalShield](https://example.com) and `Move-Out`';
    const cleaned = cleanMarkdownSnippet(raw);
    expect(cleaned).not.toContain("**");
    expect(cleaned).not.toContain("##");
    expect(cleaned).not.toContain("`");
    expect(cleaned).not.toContain("https://example.com");
    expect(cleaned).toContain("Move-Out");
    expect(cleaned).toContain("LegalShield");

    const segments = parseSnippetSegments(raw);
    expect(segments.filter((s) => s.mark).map((s) => s.text)).toEqual([
      "legal",
      "issue",
    ]);
  });
});

describe("groupMessageHitsBySession", () => {
  test("groups repeated hits from the same chat in relevance order", () => {
    const groups = groupMessageHitsBySession([
      {
        sessionId: "s1",
        sessionTitle: "Victor Dispute",
        sessionKind: "topic",
        archived: false,
        messageId: "m1",
        role: "assistant",
        createdAt: "2026-05-28T10:00:00Z",
        snippet: "first match",
      },
      {
        sessionId: "s2",
        sessionTitle: "Seattle Process",
        sessionKind: "topic",
        archived: false,
        messageId: "m2",
        role: "assistant",
        createdAt: "2026-12-24T10:00:00Z",
        snippet: "other chat",
      },
      {
        sessionId: "s1",
        sessionTitle: "Victor Dispute",
        sessionKind: "topic",
        archived: false,
        messageId: "m3",
        role: "user",
        createdAt: "2026-05-06T10:00:00Z",
        snippet: "second match in s1",
      },
    ]);
    expect(groups).toHaveLength(2);
    expect(groups[0]?.sessionId).toBe("s1");
    expect(groups[0]?.totalMatches).toBe(2);
    expect(groups[0]?.primaryHit.messageId).toBe("m1");
    expect(groups[0]?.extraHits.map((h) => h.messageId)).toEqual(["m3"]);
    expect(groups[1]?.sessionId).toBe("s2");
    expect(groups[1]?.totalMatches).toBe(1);
  });
});
