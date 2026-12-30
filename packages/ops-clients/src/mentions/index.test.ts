import { describe, expect, it } from "vitest";
import {
  extractEntityRefsFromTexts,
  queryUpstreamBacklinks,
  type MentionsFetch,
} from "./index.ts";

const partialFailureFetch: MentionsFetch = (input) => {
  const url = new URL(typeof input === "string" ? input : input.toString());
  if (url.hostname === "tracker.internal") {
    if (url.searchParams.get("ref") === "AI-123") {
      return Promise.resolve(new Response("boom", { status: 503 }));
    }
    return Promise.resolve(
      Response.json({
        items: [],
        sources: [{ source: "tracker", status: "ok" }],
      }),
    );
  }
  return Promise.resolve(
    Response.json({
      items: [],
      sources: [
        {
          source: "incidents",
          status: "unavailable",
          error: "upstream busy",
        },
      ],
    }),
  );
};

const hangingFetch: MentionsFetch = (_input, init) =>
  new Promise((_resolve, reject) => {
    init?.signal?.addEventListener(
      "abort",
      () => {
        reject(new Error("aborted"));
      },
      { once: true },
    );
  });

describe("extractEntityRefsFromTexts", () => {
  it("extracts canonical refs from commit titles, squash PR suffixes, and notes", () => {
    const refs = extractEntityRefsFromTexts({
      commitTitles: [
        "fix(delivery): recover stuck rollout for INC-42 (#7845)",
        "chore: link AI-123 and PR #7845",
      ],
      texts: [
        "Approved for AI-123 after https://github.com/shepherdjerred/monorepo/pull/7900",
        "Follow-up on FM-99",
      ],
    });

    expect(refs.map((ref) => ref.id)).toEqual([
      "INC-42",
      "shepherdjerred/monorepo#7845",
      "AI-123",
      "shepherdjerred/monorepo#7900",
      "FM-99",
    ]);
  });

  it("caps extracted refs at maxRefs", () => {
    const refs = extractEntityRefsFromTexts(
      { texts: ["AI-1 AI-2 AI-3 AI-4 AI-5"] },
      3,
    );
    expect(refs.map((ref) => ref.id)).toEqual(["AI-1", "AI-2", "AI-3"]);
  });
});

describe("queryUpstreamBacklinks", () => {
  const refs = extractEntityRefsFromTexts({ texts: ["AI-123", "INC-42"] });

  it("queries configured upstreams with localOnly=1 and merges deduplicated items", async () => {
    const seenUrls: string[] = [];
    const fetchFn: MentionsFetch = (input) => {
      const url = typeof input === "string" ? input : input.toString();
      seenUrls.push(url);
      if (url.startsWith("http://tracker.internal")) {
        return Promise.resolve(
          Response.json({
            items: [
              {
                identifier: "AI-500",
                kind: "tracker-issue",
                title: "Track delivery rollout",
                status: "In Progress",
                url: "https://tracker.tailnet-1a49.ts.net/issues/AI-500",
                reasons: ["mention"],
                snippet: "Mentions AI-123",
                updatedAt: "2026-10-20T12:00:00.000Z",
              },
            ],
            sources: [{ source: "tracker", status: "ok" }],
          }),
        );
      }
      return Promise.resolve(
        Response.json({
          items: [
            {
              identifier: "AI-500",
              kind: "tracker-issue",
              title: "Track delivery rollout",
              status: "In Progress",
              url: "https://tracker.tailnet-1a49.ts.net/issues/AI-500",
              reasons: ["link"],
              snippet: null,
              updatedAt: "2026-10-21T08:00:00.000Z",
            },
            {
              identifier: "INC-99",
              kind: "incident",
              title: "Staging outage",
              status: "resolved",
              url: "https://hub.tailnet-1a49.ts.net/incidents/INC-99",
              reasons: ["mention"],
              snippet: "Related to INC-42",
              updatedAt: "2026-10-22T09:00:00.000Z",
            },
          ],
          sources: [{ source: "incidents", status: "ok" }],
        }),
      );
    };

    const result = await queryUpstreamBacklinks(refs, {
      trackerApiUrl: "http://tracker.internal/",
      incidentsApiUrl: "http://incidents.internal/",
      limit: 10,
      fetchFn,
    });

    expect(seenUrls).toHaveLength(4);
    for (const url of seenUrls) {
      const parsed = new URL(url);
      expect(parsed.searchParams.get("localOnly")).toBe("1");
      expect(parsed.searchParams.get("limit")).toBe("10");
    }
    expect(result.refs).toEqual(["AI-123", "INC-42"]);
    expect(result.items.map((item) => item.identifier)).toEqual([
      "INC-99",
      "AI-500",
    ]);
    expect(result.items[1]?.reasons).toEqual(["mention", "link"]);
    expect(result.items[1]?.snippet).toBe("Mentions AI-123");
    expect(result.sources).toEqual([
      { source: "tracker", status: "ok" },
      { source: "incidents", status: "ok" },
    ]);
  });

  it("preserves partial unavailable status when one ref fails and another succeeds on the same source", async () => {
    const result = await queryUpstreamBacklinks(refs, {
      trackerApiUrl: "http://tracker.internal",
      incidentsApiUrl: "http://incidents.internal",
      limit: 10,
      fetchFn: partialFailureFetch,
    });

    expect(result.sources).toEqual([
      {
        source: "tracker",
        status: "unavailable",
        error: "HTTP 503 from tracker",
      },
      {
        source: "incidents",
        status: "unavailable",
        error: "upstream busy",
      },
    ]);
  });

  it("marks timed-out upstream sources as unavailable", async () => {
    const result = await queryUpstreamBacklinks(refs.slice(0, 1), {
      trackerApiUrl: "http://tracker.internal",
      limit: 10,
      timeoutMs: 20,
      fetchFn: hangingFetch,
    });

    expect(result.items).toEqual([]);
    expect(result.sources).toEqual([
      {
        source: "tracker",
        status: "unavailable",
        error: "Timed out after 20ms",
      },
    ]);
  });

  it("returns empty items and sources when unconfigured", async () => {
    const result = await queryUpstreamBacklinks(refs, { limit: 10 });
    expect(result).toEqual({
      refs: ["AI-123", "INC-42"],
      items: [],
      sources: [],
    });
  });
});
