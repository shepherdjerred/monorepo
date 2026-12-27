import { describe, expect, it, vi } from "vitest";
import {
  aggregateBacklinkSources,
  extractMentionSnippet,
  normalizeMentionRef,
  type BacklinkSourceRunner,
} from "#shared/mentions.ts";
import { Mentions } from "./index.ts";
import type { MentionsStore } from "./store.ts";

const UTF8_TOKEN = ["UTF", "8"].join("-");

function mockStore(overrides?: {
  readonly forumThrows?: Error;
}): MentionsStore {
  const now = new Date("2026-12-26T20:00:00.000Z");
  const earlier = new Date("2026-12-26T19:00:00.000Z");

  return {
    findIssueRelations: vi.fn().mockResolvedValue({
      relationsFrom: [
        {
          type: "blocks",
          to: {
            number: 2050,
            title: "Downstream rollout",
            updatedAt: earlier,
            team: { key: "AI" },
            state: { name: "Todo" },
          },
        },
      ],
      relationsTo: [],
    }),
    findIssueCandidates: vi.fn().mockResolvedValue([
      // Self-reference (should be excluded for AI-2042)
      {
        number: 2042,
        title: "AI-2042 self",
        description: "Mentions AI-2042 itself",
        updatedAt: now,
        team: { key: "AI" },
        state: { name: "In Progress" },
      },
      // False-positive candidate (AI-20420 should NOT match AI-2042)
      {
        number: 2043,
        title: "UTF-8 and HTTP-2 with AI-20420",
        description: "No exact match here",
        updatedAt: now,
        team: { key: "AI" },
        state: { name: "Backlog" },
      },
      // Real text mention
      {
        number: 2044,
        title: "Follow-up task",
        description: "Depends on AI-2042 and PR #6800.",
        updatedAt: now,
        team: { key: "AI" },
        state: { name: "In Progress" },
      },
    ]),
    findCommentCandidates: vi.fn().mockResolvedValue([
      {
        body: "Confirmed in comment: see AI-2042 for root cause.",
        issue: {
          number: 2050,
          title: "Downstream rollout",
          updatedAt: now,
          team: { key: "AI" },
          state: { name: "Todo" },
        },
      },
    ]),
    findForumIssueLinks:
      overrides?.forumThrows === undefined
        ? vi.fn().mockResolvedValue([
            {
              number: 1125,
              title: "First-party polish plan",
              state: "open",
              lastActivityAt: now,
            },
          ])
        : vi.fn().mockRejectedValue(overrides.forumThrows),
    findForumPostCandidates:
      overrides?.forumThrows === undefined
        ? vi.fn().mockResolvedValue([
            {
              number: 1130,
              title: "Incident review",
              body: "Tracked under AI-2042 (not UTF-8).",
              resolutionNote: null,
              state: "open",
              lastActivityAt: earlier,
            },
          ])
        : vi.fn().mockRejectedValue(overrides.forumThrows),
    findForumReplyCandidates:
      overrides?.forumThrows === undefined
        ? vi.fn().mockResolvedValue([])
        : vi.fn().mockRejectedValue(overrides.forumThrows),
  };
}

describe("tracker read-time backlinks (D17)", () => {
  it("normalizes canonical refs and rejects UTF-8 / HTTP-2", () => {
    expect(normalizeMentionRef("AI-2042")?.id).toBe("AI-2042");
    expect(normalizeMentionRef("INC-42")?.id).toBe("INC-42");
    expect(normalizeMentionRef("SEC-12")?.id).toBe("SEC-12");
    expect(normalizeMentionRef("#6800")?.id).toBe(
      "shepherdjerred/monorepo#6800",
    );

    expect(normalizeMentionRef(UTF8_TOKEN)).toBeNull();
    expect(normalizeMentionRef("HTTP-2")).toBeNull();
    expect(normalizeMentionRef("SHA-256")).toBeNull();
  });

  it("uses ops-model/entity-refs grammar so UTF-8, HTTP-2, and prefix collisions never false-match", () => {
    const ai2042 = normalizeMentionRef("AI-2042");
    expect(ai2042).not.toBeNull();
    if (ai2042 === null) return;

    expect(
      extractMentionSnippet("UTF-8 HTTP-2 AI-20420 foo-AI-2042", ai2042),
    ).toBeNull();
    expect(extractMentionSnippet("See AI-2042 for details", ai2042)).toContain(
      "AI-2042",
    );
  });

  it("computes read-time backlinks across explicit relations, issue/comment text, and forum posts", async () => {
    const mentions = new Mentions(mockStore(), {
      publicOrigin: "https://tracker.tailnet-1a49.ts.net",
    });

    const result = await mentions.byRef({ ref: "ai-2042", limit: 50 });

    expect(result.ref).toBe("AI-2042");
    expect(result.kind).toBe("tracker-issue");
    expect(result.sources.map((s) => [s.source, s.status])).toEqual([
      ["tracker-issues", "ok"],
      ["tracker-forum", "ok"],
    ]);

    const ids = result.items.map((item) => item.identifier);
    // Self (AI-2042) and false-positive (AI-2043 with AI-20420) are excluded.
    expect(ids).not.toContain("AI-2042");
    expect(ids).not.toContain("AI-2043");
    // Explicit relation + comment mention on AI-2050 are merged into one item.
    expect(ids).toContain("AI-2050");
    expect(ids).toContain("AI-2044");
    expect(ids).toContain("FM-1125");
    expect(ids).toContain("FM-1130");

    const ai2050 = result.items.find((item) => item.identifier === "AI-2050");
    expect(ai2050?.reasons).toEqual(["relation", "mention"]);
  });

  it("explicitly reports failing and timed-out sources as unavailable instead of omitting them", async () => {
    const timedOutIncidents: BacklinkSourceRunner = {
      source: "incidents",
      fetch: async () =>
        new Promise((resolve) => {
          setTimeout(() => {
            resolve([]);
          }, 200);
        }),
    };
    const mentions = new Mentions(
      mockStore({ forumThrows: new Error("forum pool exhausted") }),
      {
        extraSources: [timedOutIncidents],
        timeoutMs: 30,
      },
    );

    const result = await mentions.byRef({ ref: "AI-2042", limit: 50 });

    // Healthy source still delivers its backlinks.
    expect(result.items.map((item) => item.identifier)).toEqual(
      expect.arrayContaining(["AI-2044", "AI-2050"]),
    );
    expect(result.sources).toEqual([
      expect.objectContaining({ source: "tracker-issues", status: "ok" }),
      expect.objectContaining({
        source: "tracker-forum",
        status: "unavailable",
        error: "forum pool exhausted",
        items: [],
      }),
      expect.objectContaining({
        source: "incidents",
        status: "unavailable",
        error: "Timed out after 30ms",
        items: [],
      }),
    ]);
  });

  it("rejects unrecognized refs like UTF-8 with BAD_REQUEST", async () => {
    const mentions = new Mentions(mockStore());
    await expect(
      mentions.byRef({ ref: UTF8_TOKEN, limit: 50 }),
    ).rejects.toThrow(/not a recognized entity reference/u);
  });

  it("merges duplicate items across sources while preserving unavailable status", async () => {
    const target = normalizeMentionRef("INC-42");
    expect(target).not.toBeNull();
    if (target === null) return;

    const result = await aggregateBacklinkSources(
      target,
      [
        {
          source: "tracker-issues",
          fetch: async () => [
            {
              identifier: "AI-10",
              kind: "tracker-issue",
              title: "Fix outage",
              status: "In Progress",
              url: "https://tracker.tailnet-1a49.ts.net/issues/AI-10",
              reasons: ["mention"],
              snippet: "Tracking INC-42",
              updatedAt: "2026-12-26T20:00:00.000Z",
            },
          ],
        },
        {
          source: "incidents",
          fetch: async () => {
            throw new Error("hub unreachable");
          },
        },
      ],
      50,
      50,
    );

    expect(result.items).toHaveLength(1);
    expect(result.sources).toEqual([
      expect.objectContaining({ source: "tracker-issues", status: "ok" }),
      expect.objectContaining({
        source: "incidents",
        status: "unavailable",
        error: "hub unreachable",
      }),
    ]);
  });
});

describe("tracker cross-service backlinks (D17)", () => {
  it("skips remote sources when localOnly is true to prevent recursive aggregation", async () => {
    const remoteFetch = vi.fn().mockResolvedValue([]);
    const mentions = new Mentions(mockStore(), {
      extraSources: [{ source: "incidents", fetch: remoteFetch }],
    });

    const result = await mentions.byRef({
      ref: "AI-2042",
      limit: 50,
      localOnly: true,
    });

    expect(remoteFetch).not.toHaveBeenCalled();
    expect(result.sources.map((s) => s.source)).toEqual([
      "tracker-issues",
      "tracker-forum",
    ]);
  });

  it("passes localOnly=1 to incidents HTTP source and preserves partial upstream unavailable statuses", async () => {
    const seenUrls: string[] = [];
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (target) => {
        seenUrls.push(target instanceof Request ? target.url : String(target));
        const payload = {
          ref: "AI-2042",
          kind: "tracker-issue",
          items: [
            {
              identifier: "INC-9",
              kind: "incident",
              title: "Partial outage",
              status: "investigating",
              url: "https://hub.tailnet-1a49.ts.net/incidents/INC-9",
              reasons: ["mention"],
              snippet: "Linked to AI-2042",
              updatedAt: "2026-12-26T20:30:00.000Z",
            },
          ],
          sources: [
            {
              source: "incidents",
              status: "ok",
              items: [
                {
                  identifier: "INC-9",
                  kind: "incident",
                  title: "Partial outage",
                  status: "investigating",
                  url: "https://hub.tailnet-1a49.ts.net/incidents/INC-9",
                  reasons: ["mention"],
                  snippet: "Linked to AI-2042",
                  updatedAt: "2026-12-26T20:30:00.000Z",
                },
              ],
            },
            {
              source: "incidents-archive",
              status: "unavailable",
              error: "archive read replica offline",
              items: [],
            },
          ],
        };
        return Response.json(payload);
      });

    try {
      const mentions = new Mentions(mockStore(), {
        incidentsApiUrl: "https://hub.tailnet-1a49.ts.net/api/incidents",
      });

      const result = await mentions.byRef({ ref: "AI-2042", limit: 50 });

      expect(seenUrls).toHaveLength(1);
      const url = new URL(seenUrls[0] ?? "");
      expect(url.pathname).toBe("/api/incidents/mentions");
      expect(url.searchParams.get("localOnly")).toBe("1");

      expect(result.items.map((item) => item.identifier)).toContain("INC-9");
      expect(result.sources).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ source: "incidents", status: "ok" }),
          expect.objectContaining({
            source: "incidents-archive",
            status: "unavailable",
            error: "archive read replica offline",
          }),
        ]),
      );
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
