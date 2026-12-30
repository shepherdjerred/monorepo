import { parseEntityRef } from "@shepherdjerred/ops-model/entity-refs.ts";
import { describe, expect, it, vi } from "vitest";
import {
  createHttpBacklinkProvider,
  extractBoardEntityRefs,
  queryBacklinksForRefs,
  type BacklinkProvider,
} from "./mentions.ts";

function requireRef(raw: string) {
  const parsed = parseEntityRef(raw);
  if (parsed === null) throw new Error(`Invalid test ref: ${raw}`);
  return parsed;
}

describe("extractBoardEntityRefs", () => {
  it("extracts unique canonical refs from board text and ignores non-entity tokens", () => {
    const refs = extractBoardEntityRefs([
      "Plan for AI-2042 (UTF-8 / HTTP-2 safe)",
      "Follows FM-1125 and INC-42, see also AI-2042 and PR #7801",
      "https://tracker.tailnet-1a49.ts.net/issues/SJ-9",
    ]);

    expect(refs.map((ref) => ref.id)).toEqual([
      "AI-2042",
      "FM-1125",
      "INC-42",
      "shepherdjerred/monorepo#7801",
      "SJ-9",
    ]);
  });

  it("caps extracted refs at maxRefs", () => {
    const refs = extractBoardEntityRefs(["AI-1 AI-2 AI-3 AI-4"], 2);
    expect(refs.map((ref) => ref.id)).toEqual(["AI-1", "AI-2"]);
  });
});

describe("createHttpBacklinkProvider", () => {
  it("passes localOnly=1 and preserves upstream partial unavailable sources", async () => {
    const seenUrls: string[] = [];
    const provider = createHttpBacklinkProvider({
      name: "tracker",
      baseUrl: "http://tracker.internal:3000/",
      path: "/api/mentions",
      fetch: (input) => {
        seenUrls.push(String(input));
        return Promise.resolve(
          Response.json(
            {
              ref: "AI-2042",
              kind: "tracker-issue",
              items: [
                {
                  identifier: "FM-1125",
                  kind: "forum-thread",
                  title: "Plan v5 coordination",
                  status: "open",
                  url: "https://tracker.tailnet-1a49.ts.net/forum/FM-1125",
                  reasons: ["mention"],
                  snippet: "Reviewing board for AI-2042",
                  updatedAt: "2026-12-29T12:00:00.000Z",
                },
              ],
              sources: [
                {
                  source: "tracker-forum",
                  status: "ok",
                  items: [
                    {
                      identifier: "FM-1125",
                      kind: "forum-thread",
                      title: "Plan v5 coordination",
                      status: "open",
                      url: "https://tracker.tailnet-1a49.ts.net/forum/FM-1125",
                      reasons: ["mention"],
                      snippet: "Reviewing board for AI-2042",
                      updatedAt: "2026-12-29T12:00:00.000Z",
                    },
                  ],
                },
                {
                  source: "tracker-issues",
                  status: "unavailable",
                  error: "Query timed out",
                  items: [],
                },
              ],
            },
            { status: 200 },
          ),
        );
      },
    });

    const result = await provider.fetchForRef(
      requireRef("AI-2042"),
      25,
      new AbortController().signal,
    );

    expect(seenUrls).toHaveLength(1);
    const parsedUrl = new URL(seenUrls[0] ?? "");
    expect(parsedUrl.pathname).toBe("/api/mentions");
    expect(parsedUrl.searchParams.get("ref")).toBe("AI-2042");
    expect(parsedUrl.searchParams.get("limit")).toBe("25");
    expect(parsedUrl.searchParams.get("localOnly")).toBe("1");

    expect(result.items).toHaveLength(1);
    expect(result.sources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: "tracker-forum", status: "ok" }),
        expect.objectContaining({
          source: "tracker-issues",
          status: "unavailable",
          error: "Query timed out",
        }),
      ]),
    );
  });
});

describe("queryBacklinksForRefs", () => {
  it("merges items, enforces bounded timeout, and surfaces timed-out sources as unavailable", async () => {
    const fastTracker: BacklinkProvider = {
      name: "tracker",
      fetchForRef: () =>
        Promise.resolve({
          items: [
            {
              identifier: "AI-3000",
              kind: "tracker-issue",
              title: "Follow-up task",
              status: "Todo",
              url: "https://tracker.tailnet-1a49.ts.net/issues/AI-3000",
              reasons: ["mention"],
              snippet: "Discussed in AI-2042 review",
              updatedAt: "2026-12-29T10:00:00.000Z",
            },
          ],
          sources: [
            {
              source: "tracker-issues",
              status: "ok",
              items: [
                {
                  identifier: "AI-3000",
                  kind: "tracker-issue",
                  title: "Follow-up task",
                  status: "Todo",
                  url: "https://tracker.tailnet-1a49.ts.net/issues/AI-3000",
                  reasons: ["mention"],
                  snippet: "Discussed in AI-2042 review",
                  updatedAt: "2026-12-29T10:00:00.000Z",
                },
              ],
            },
          ],
        }),
    };

    const slowIncidents: BacklinkProvider = {
      name: "incidents",
      fetchForRef: (_ref, _limit, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            reject(new Error("aborted"));
          });
        }),
    };

    const result = await queryBacklinksForRefs(
      [requireRef("AI-2042")],
      [fastTracker, slowIncidents],
      { limit: 20, timeoutMs: 25 },
    );

    expect(result.items.map((item) => item.identifier)).toEqual(["AI-3000"]);
    expect(result.sources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: "tracker-issues", status: "ok" }),
        expect.objectContaining({
          source: "incidents",
          status: "unavailable",
          error: "Timed out after 25ms",
        }),
      ]),
    );
  });

  it("never erases an unavailable status when another ref succeeds on the same source", async () => {
    const flakyTracker: BacklinkProvider = {
      name: "tracker",
      fetchForRef: (ref) => {
        if (ref.id === "AI-1") {
          return Promise.resolve({
            items: [],
            sources: [
              {
                source: "tracker-issues",
                status: "unavailable",
                error: "DB timeout",
                items: [],
              },
            ],
          });
        }
        return Promise.resolve({
          items: [
            {
              identifier: "AI-9",
              kind: "tracker-issue",
              title: "Linked issue",
              status: "In Progress",
              url: "https://tracker.tailnet-1a49.ts.net/issues/AI-9",
              reasons: ["relation"],
              snippet: null,
              updatedAt: "2026-12-29T15:00:00.000Z",
            },
          ],
          sources: [
            {
              source: "tracker-issues",
              status: "ok",
              items: [],
            },
          ],
        });
      },
    };

    const result = await queryBacklinksForRefs(
      [requireRef("AI-1"), requireRef("AI-2")],
      [flakyTracker],
      { limit: 20, timeoutMs: 500 },
    );

    expect(result.items.map((item) => item.identifier)).toEqual(["AI-9"]);
    expect(result.sources).toEqual([
      expect.objectContaining({
        source: "tracker-issues",
        status: "unavailable",
        error: "DB timeout",
      }),
    ]);
  });

  it("returns empty without invoking providers when there are no refs", async () => {
    const fetchForRef = vi.fn();
    const result = await queryBacklinksForRefs(
      [],
      [{ name: "tracker", fetchForRef }],
      { limit: 10 },
    );
    expect(result).toEqual({ items: [], sources: [] });
    expect(fetchForRef).not.toHaveBeenCalled();
  });
});
