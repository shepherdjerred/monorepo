import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import {
  aggregateBacklinkSources,
  normalizeMentionRef,
  type BacklinkSourceRunner,
} from "#domain/mentions.ts";
import { staticIncidentsFlags } from "#infrastructure/flags.ts";
import { createInMemoryIncidentsRepository } from "#infrastructure/in-memory-repository.ts";
import { createIncidentEventBus } from "#server/event-bus.ts";
import { createIncidentsHubServer } from "#server/hub-server.ts";
import { registerIncidentRoutes } from "#server/routes.ts";
import { createIncidentsService } from "#server/service.ts";
import {
  DeclareIncidentInputSchema,
  type ActorInput,
} from "#shared/contract.ts";
import { BacklinksResultSchema } from "#shared/mentions-contract.ts";

const UTF8_TOKEN = ["UTF", "8"].join("-");

const ACTOR: ActorInput = {
  key: "human:jerred",
  kind: "human",
  name: "Jerred",
};

function makeService(backlinkSources?: readonly BacklinkSourceRunner[]) {
  const repository = createInMemoryIncidentsRepository();
  const bus = createIncidentEventBus();
  let tick = Date.parse("2026-12-26T20:00:00.000Z");
  let idCounter = 1;
  const service = createIncidentsService({
    repository,
    bus,
    flags: staticIncidentsFlags(),
    publicOrigin: "https://hub.tailnet-1a49.ts.net",
    clock: () => {
      tick += 1000;
      return new Date(tick);
    },
    newId: () =>
      `00000000-0000-4000-8000-${String(idCounter++).padStart(12, "0")}`,
    newToken: () => "tok_" + "a".repeat(32),
    backlinkSources,
    backlinkTimeoutMs: 50,
  });
  return { service, bus };
}

describe("incidents read-time backlinks (D17)", () => {
  it("normalizes canonical refs and rejects non-entity tokens like UTF-8 and HTTP-2", () => {
    expect(normalizeMentionRef("ai-2042")?.id).toBe("AI-2042");
    expect(normalizeMentionRef("INC-42")?.id).toBe("INC-42");
    expect(normalizeMentionRef("FM-1125")?.id).toBe("FM-1125");
    expect(normalizeMentionRef("SEC-12")?.id).toBe("SEC-12");
    expect(normalizeMentionRef("#6800")?.id).toBe(
      "shepherdjerred/monorepo#6800",
    );
    expect(normalizeMentionRef("PR #6800")?.id).toBe(
      "shepherdjerred/monorepo#6800",
    );

    expect(normalizeMentionRef(UTF8_TOKEN)).toBeNull();
    expect(normalizeMentionRef("HTTP-2")).toBeNull();
    expect(normalizeMentionRef("SHA-256")).toBeNull();
    expect(normalizeMentionRef("not-a-ref")).toBeNull();
  });

  it("never false-matches UTF-8, HTTP-2, prefix collisions, or foreign repo PRs", async () => {
    const { service } = makeService();
    await service.declare(
      DeclareIncidentInputSchema.parse({
        actor: ACTOR,
        title: "Encoding UTF-8 over HTTP-2 for AI-2042",
        summary: "See upstream/other PR #6800 for details.",
        systems: ["main-ci"],
        exitCondition: "Fixed",
        links: [
          {
            kind: "url",
            ref: "https://tracker.tailnet-1a49.ts.net/issues/AI-2042",
            url: "https://tracker.tailnet-1a49.ts.net/issues/AI-2042",
          },
        ],
      }),
    );

    const ai20 = await service.mentions({ ref: "AI-20", limit: 50 });
    expect(ai20.items).toEqual([]);
    const pr6800 = await service.mentions({ ref: "#6800", limit: 50 });
    expect(pr6800.items).toEqual([]);
    const ai2042 = await service.mentions({ ref: "AI-2042", limit: 50 });
    expect(ai2042.items).toHaveLength(1);
    expect(ai2042.items[0]?.reasons).toEqual(["link", "mention"]);
  });
});

describe("incidents read-time backlinks service and routes (D17)", () => {
  it("finds incidents via explicit IncidentLink rows and current text/updates, excluding self", async () => {
    const { service } = makeService();
    const inc1 = await service.declare(
      DeclareIncidentInputSchema.parse({
        actor: ACTOR,
        title: "CI stalled on AI-2042",
        summary: "Investigating UTF-8 and HTTP-2 noise; linked to AI-2042.",
        systems: ["main-ci"],
        exitCondition: "Main is green",
        links: [{ kind: "pr", ref: "6800", title: "Fix CI" }],
      }),
    );
    const inc2 = await service.declare(
      DeclareIncidentInputSchema.parse({
        actor: ACTOR,
        title: "Delivery backlog after INC-1",
        summary: "Triggered while INC-1 was active.",
        systems: ["delivery"],
        exitCondition: "Queue drained",
      }),
    );
    await service.postUpdate({
      actor: ACTOR,
      ref: inc2.identifier,
      expectedRevision: inc2.revision,
      body: "Follow-up tracked in AI-2042 and PR #6800.",
    });

    const aiMentions = await service.mentions({ ref: "AI-2042", limit: 50 });
    expect(aiMentions.ref).toBe("AI-2042");
    expect(aiMentions.sources).toEqual([
      expect.objectContaining({ source: "incidents", status: "ok" }),
    ]);
    expect(aiMentions.items.map((item) => item.identifier)).toEqual([
      inc2.identifier,
      inc1.identifier,
    ]);

    const prMentions = await service.mentions({ ref: "#6800", limit: 50 });
    expect(prMentions.ref).toBe("shepherdjerred/monorepo#6800");
    const inc1Item = prMentions.items.find(
      (item) => item.identifier === inc1.identifier,
    );
    const inc2Item = prMentions.items.find(
      (item) => item.identifier === inc2.identifier,
    );
    expect(inc1Item?.reasons).toContain("link");
    expect(inc2Item?.reasons).toContain("mention");

    // Self-reference check: INC-1 should NOT backlink itself, only INC-2.
    const inc1Mentions = await service.mentions({
      ref: inc1.identifier,
      limit: 50,
    });
    expect(inc1Mentions.items.map((item) => item.identifier)).toEqual([
      inc2.identifier,
    ]);
  });

  it("reports timed-out and failing sources explicitly as unavailable", async () => {
    const target = normalizeMentionRef("AI-2042");
    expect(target).not.toBeNull();
    if (target === null) return;

    const healthy: BacklinkSourceRunner = {
      source: "incidents",
      fetch: async () => [
        {
          identifier: "INC-7",
          kind: "incident",
          title: "Broken deploy",
          status: "investigating",
          url: "https://hub.tailnet-1a49.ts.net/incidents/INC-7",
          reasons: ["mention"],
          snippet: "Caused by AI-2042",
          updatedAt: "2026-12-26T20:00:00.000Z",
        },
      ],
    };
    const timedOut: BacklinkSourceRunner = {
      source: "tracker",
      fetch: async () =>
        new Promise((resolve) => {
          setTimeout(() => {
            resolve([]);
          }, 200);
        }),
    };
    const failing: BacklinkSourceRunner = {
      source: "security",
      fetch: async () => {
        throw new Error("connection refused");
      },
    };

    const result = await aggregateBacklinkSources(
      target,
      [healthy, timedOut, failing],
      50,
      30,
    );

    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.identifier).toBe("INC-7");
    expect(result.sources).toEqual([
      expect.objectContaining({ source: "incidents", status: "ok" }),
      expect.objectContaining({
        source: "tracker",
        status: "unavailable",
        error: "Timed out after 30ms",
        items: [],
      }),
      expect.objectContaining({
        source: "security",
        status: "unavailable",
        error: "connection refused",
        items: [],
      }),
    ]);
  });

  it("serves GET /mentions over HTTP and rejects invalid refs with 400", async () => {
    const { service, bus } = makeService();
    await service.declare(
      DeclareIncidentInputSchema.parse({
        actor: ACTOR,
        title: "Mentions SEC-12",
        summary: "Investigating SEC-12",
        systems: ["hub"],
        exitCondition: "Patched",
      }),
    );
    const app = new Hono();
    registerIncidentRoutes(app, {
      service,
      bus,
      webhookToken: undefined,
      opsIngestToken: undefined,
      heartbeatMs: 8000,
    });

    const ok = await app.request("/mentions?ref=SEC-12");
    expect(ok.status).toBe(200);
    const body = BacklinksResultSchema.parse(await ok.json());
    expect(body.ref).toBe("SEC-12");
    expect(body.items.map((item) => item.identifier)).toEqual(["INC-1"]);

    const bad = await app.request(`/mentions?ref=${UTF8_TOKEN}`);
    expect(bad.status).toBe(400);
  });
});

describe("incidents cross-service backlinks (D17)", () => {
  it("skips remote backlink sources when localOnly=1 is passed over HTTP", async () => {
    const remoteFetch = vi.fn().mockResolvedValue([]);
    const { service, bus } = makeService([
      { source: "tracker", fetch: remoteFetch },
    ]);
    const app = new Hono();
    registerIncidentRoutes(app, {
      service,
      bus,
      webhookToken: undefined,
      opsIngestToken: undefined,
      heartbeatMs: 8000,
    });

    const res = await app.request("/mentions?ref=AI-2042&localOnly=1");
    expect(res.status).toBe(200);
    const body = BacklinksResultSchema.parse(await res.json());
    expect(remoteFetch).not.toHaveBeenCalled();
    expect(body.sources.map((s) => s.source)).toEqual(["incidents"]);
  });

  it("passes localOnly=1 to Tracker HTTP source and preserves partial upstream unavailable statuses", async () => {
    const requestedUrls: string[] = [];
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) => {
        requestedUrls.push(
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url,
        );
        return Response.json({
          ref: "INC-42",
          kind: "incident",
          items: [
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
          sources: [
            {
              source: "tracker-issues",
              status: "ok",
              items: [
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
              source: "tracker-forum",
              status: "unavailable",
              error: "forum pool exhausted",
              items: [],
            },
          ],
        });
      });

    try {
      const server = createIncidentsHubServer({
        repository: createInMemoryIncidentsRepository(),
        flags: staticIncidentsFlags(),
        trackerUrl: "https://tracker.tailnet-1a49.ts.net",
      });

      const result = await server.service.mentions({
        ref: "INC-42",
        limit: 50,
      });

      expect(requestedUrls).toHaveLength(1);
      const url = new URL(requestedUrls[0] ?? "");
      expect(url.pathname).toBe("/api/mentions");
      expect(url.searchParams.get("localOnly")).toBe("1");

      expect(result.items.map((item) => item.identifier)).toContain("AI-10");
      expect(result.sources).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ source: "incidents", status: "ok" }),
          expect.objectContaining({ source: "tracker-issues", status: "ok" }),
          expect.objectContaining({
            source: "tracker-forum",
            status: "unavailable",
            error: "forum pool exhausted",
          }),
        ]),
      );
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
