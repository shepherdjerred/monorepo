import { TRPCError } from "@trpc/server";
import { describe, expect, it } from "vitest";
import { createInMemorySecurityRepository } from "#infrastructure/in-memory-repository.ts";
import { createSecurityHubServer } from "#server/hub-server.ts";
import { createFindingMentionsFetcher } from "#server/mentions.ts";

const ACTOR = {
  key: "human:jerred@example.com",
  kind: "human" as const,
  name: "Jerred",
};

const TRACKER_ITEM = {
  kind: "tracker-issue" as const,
  identifier: "AI-402",
  title: "Harden auth proxy headers",
  url: "https://tracker.tailnet-1a49.ts.net/issues/AI-402",
  status: "In Progress",
  updatedAt: "2026-12-30T07:00:00.000Z",
  snippet: "Addresses SEC-1 header spoofing.",
  reasons: ["mention" as const],
};

const INCIDENT_ITEM = {
  kind: "incident" as const,
  identifier: "INC-19",
  title: "Unexpected proxy bypass alert",
  url: "https://hub.tailnet-1a49.ts.net/incidents/INC-19",
  status: "open",
  updatedAt: "2026-12-30T08:00:00.000Z",
  snippet: "Linked to SEC-1 and AI-402.",
  reasons: ["link" as const],
};

function stubFetch(
  handler: (url: string, init?: RequestInit) => Promise<Response> | Response,
): (input: string, init?: RequestInit) => Promise<Response> {
  return (input, init) => Promise.resolve(handler(input, init));
}

describe("createFindingMentionsFetcher", () => {
  it("queries Tracker and Incidents with localOnly=1, merges and sorts results", async () => {
    const requestedUrls: string[] = [];
    const fetchMentions = createFindingMentionsFetcher({
      trackerApiUrl: "https://tracker.internal/",
      incidentsApiUrl: "https://incidents.internal/",
      fetchImpl: stubFetch((url) => {
        requestedUrls.push(url);
        if (url.startsWith("https://tracker.internal/api/mentions")) {
          return Response.json({
            items: [TRACKER_ITEM],
            sources: [{ source: "tracker", status: "ok" }],
          });
        }
        return Response.json({
          items: [
            INCIDENT_ITEM,
            {
              ...TRACKER_ITEM,
              reasons: ["relation"],
              updatedAt: "2026-12-30T07:30:00.000Z",
            },
          ],
          sources: [{ source: "incidents", status: "ok" }],
        });
      }),
    });

    const result = await fetchMentions("SEC-1", 20);
    expect(requestedUrls).toEqual([
      "https://tracker.internal/api/mentions?ref=SEC-1&limit=20&localOnly=1",
      "https://incidents.internal/mentions?ref=SEC-1&limit=20&localOnly=1",
    ]);
    expect(result.ref).toBe("SEC-1");
    expect(result.items.map((item) => item.identifier)).toEqual([
      "INC-19",
      "AI-402",
    ]);
    expect(result.items[1]?.reasons).toEqual(["mention", "relation"]);
    expect(result.sources).toEqual([
      { source: "tracker", status: "ok" },
      { source: "incidents", status: "ok" },
    ]);
  });

  it("preserves timed-out and partial-upstream unavailable source statuses", async () => {
    const fetchMentions = createFindingMentionsFetcher({
      trackerApiUrl: "https://tracker.internal",
      incidentsApiUrl: "https://incidents.internal",
      timeoutMs: 25,
      fetchImpl: stubFetch((url, init) => {
        if (url.includes("tracker.internal")) {
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener(
              "abort",
              () => {
                reject(new DOMException("aborted", "AbortError"));
              },
              { once: true },
            );
          });
        }
        return Response.json({
          items: [INCIDENT_ITEM],
          sources: [
            { source: "incidents", status: "ok" },
            {
              source: "incidents-archive",
              status: "unavailable",
              error: "upstream degraded",
            },
          ],
        });
      }),
    });

    const result = await fetchMentions("SEC-1", 50);
    expect(result.items).toEqual([INCIDENT_ITEM]);
    expect(result.sources).toEqual([
      {
        source: "tracker",
        status: "unavailable",
        error: "Timed out after 25ms",
      },
      { source: "incidents", status: "ok" },
      {
        source: "incidents-archive",
        status: "unavailable",
        error: "upstream degraded",
      },
    ]);
  });

  it("records unavailable status on HTTP failure without failing the lookup", async () => {
    const fetchMentions = createFindingMentionsFetcher({
      trackerApiUrl: "https://tracker.internal",
      incidentsApiUrl: "https://incidents.internal",
      fetchImpl: stubFetch((url) => {
        if (url.includes("tracker.internal")) {
          return new Response("upstream down", { status: 503 });
        }
        return Response.json({ items: [], sources: [] });
      }),
    });

    const result = await fetchMentions("SEC-9", 10);
    expect(result.items).toEqual([]);
    expect(result.sources).toEqual([
      { source: "tracker", status: "unavailable", error: "HTTP 503" },
      { source: "incidents", status: "ok" },
    ]);
  });
});

describe("findingMentions tRPC procedure", () => {
  it("resolves UUID and lowercase refs to canonical SEC-N and rejects unknown refs", async () => {
    const seenRefs: string[] = [];
    const server = createSecurityHubServer({
      repository: createInMemorySecurityRepository(),
      fetchFindingMentions: (identifier, limit) => {
        seenRefs.push(`${identifier}:${String(limit)}`);
        return Promise.resolve({
          ref: identifier,
          items: [TRACKER_ITEM],
          sources: [{ source: "tracker", status: "ok" }],
        });
      },
    });

    await server.service.upsertProject({
      actor: ACTOR,
      slug: "monorepo",
      name: "Monorepo",
    });
    const finding = await server.service.upsertFinding({
      actor: ACTOR,
      projectSlug: "monorepo",
      title: "Header trust boundary bypass",
      severity: "high",
      category: "access-control",
    });

    const caller = server.trpc.router.createCaller({
      service: server.service,
      viewer: ACTOR,
    });

    const byUuid = await caller.findingMentions({ ref: finding.id, limit: 15 });
    expect(byUuid.ref).toBe("SEC-1");
    expect(byUuid.items).toHaveLength(1);

    const byLower = await caller.findingMentions({ ref: "sec-1" });
    expect(byLower.ref).toBe("SEC-1");
    expect(seenRefs).toEqual(["SEC-1:15", "SEC-1:50"]);

    await expect(
      caller.findingMentions({ ref: "SEC-999" }),
    ).rejects.toBeInstanceOf(TRPCError);
  });
});
