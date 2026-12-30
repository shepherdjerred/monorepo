import { describe, expect, it } from "vitest";
import { createMentionsClient } from "./mentions-client.ts";

describe("createMentionsClient", () => {
  it("queries Tracker and Incidents with localOnly=1 and preserves partial unavailable sources", async () => {
    const requestedUrls: string[] = [];
    const fetchMentions = createMentionsClient({
      trackerApiUrl: "http://tracker.local:7351/",
      incidentsApiUrl: "http://hub.local/api/incidents/",
      fetchFn: (input) => {
        const url = input.toString();
        requestedUrls.push(url);
        if (url.startsWith("http://tracker.local:7351/")) {
          return Promise.resolve(
            Response.json({
              ref: "ERR-42",
              items: [
                {
                  identifier: "AI-412",
                  kind: "tracker-issue",
                  title: "Fix match loader null dereference",
                  status: "In Progress",
                  url: "https://tracker.tailnet-1a49.ts.net/issues/AI-412",
                  reasons: ["mention"],
                  snippet: "Tracking ERR-42 from INC-9",
                  updatedAt: "2026-12-28T10:00:00.000Z",
                },
              ],
              sources: [
                { source: "tracker-issues", status: "ok", items: [] },
                {
                  source: "tracker-forum",
                  status: "unavailable",
                  error: "forum db timeout",
                  items: [],
                },
              ],
            }),
          );
        }
        return Promise.resolve(
          Response.json({
            ref: "ERR-42",
            items: [
              {
                identifier: "INC-9",
                kind: "incident",
                title: "Scout API 500s",
                status: "investigating",
                url: "https://hub.tailnet-1a49.ts.net/incidents/INC-9",
                reasons: ["link"],
                snippet: "Triggered by ERR-42",
                updatedAt: "2026-12-29T12:00:00.000Z",
              },
            ],
            sources: [{ source: "incidents", status: "ok", items: [] }],
          }),
        );
      },
    });

    const result = await fetchMentions("ERR-42", 25);

    expect(requestedUrls).toEqual([
      "http://tracker.local:7351/api/mentions?ref=ERR-42&limit=25&localOnly=1",
      "http://hub.local/api/incidents/mentions?ref=ERR-42&limit=25&localOnly=1",
    ]);
    expect(result.ref).toBe("ERR-42");
    expect(result.items.map((item) => item.identifier)).toEqual([
      "INC-9",
      "AI-412",
    ]);
    expect(result.sources).toEqual([
      { source: "tracker-issues", status: "ok" },
      {
        source: "tracker-forum",
        status: "unavailable",
        error: "forum db timeout",
      },
      { source: "incidents", status: "ok" },
    ]);
  });

  it("reports HTTP failures and timeouts as unavailable without dropping healthy sources", async () => {
    const fetchMentions = createMentionsClient({
      trackerApiUrl: "http://tracker.local:7351",
      incidentsApiUrl: "http://hub.local/api/incidents",
      timeoutMs: 25,
      fetchFn: (input, init) => {
        const url = input.toString();
        if (url.startsWith("http://tracker.local:7351/")) {
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              reject(new Error("aborted"));
            });
          });
        }
        return Promise.resolve(new Response("boom", { status: 503 }));
      },
    });

    const result = await fetchMentions("ERR-7", 10);
    expect(result.items).toEqual([]);
    expect(result.sources).toEqual([
      {
        source: "tracker",
        status: "unavailable",
        error: "Timed out after 25ms",
      },
      {
        source: "incidents",
        status: "unavailable",
        error: "HTTP 503 from incidents",
      },
    ]);
  });
});
