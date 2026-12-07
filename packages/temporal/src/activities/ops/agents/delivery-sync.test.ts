import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  extractAgentKeyFromText,
  extractAgentKeysFromText,
  prRefCandidates,
  reconcileAgentDelivery,
} from "./delivery-sync.ts";

const PR_LINK_UUID = "11111111-1111-4111-8111-111111111111";

const LinksByRefQuerySchema = z.object({
  kind: z.string(),
  refId: z.string(),
});

const UpsertLinksPayloadSchema = z.object({
  agentKey: z.string(),
  source: z.string(),
  links: z.array(z.record(z.string(), z.unknown())),
});
type UpsertLinksPayload = z.infer<typeof UpsertLinksPayloadSchema>;

function requestUrl(input: string | URL | Request): URL {
  if (typeof input === "string") return new URL(input);
  return input instanceof URL ? input : new URL(input.url);
}

function handleDeliveryRequest(url: URL): Response {
  const routes: Record<string, unknown> = {
    "/api/v1/builds": {
      items: [
        {
          id: "bld-pr-1",
          serviceId: "tracker",
          sourceRevision: "a".repeat(40),
          ciUrl: "https://ci.example.test/100",
          status: "verified",
        },
        {
          id: "bld-trailer-2",
          serviceId: "artifacts",
          sourceRevision: "b".repeat(40),
          ciUrl: "https://ci.example.test/101",
          status: "verified",
        },
      ],
      nextCursor: null,
    },
    "/api/v1/builds/bld-pr-1/source": {
      state: "available",
      data: {
        sha: "a".repeat(40),
        headline: "feat(tracker): emit links",
        body: "Details",
        pullRequest: {
          number: 5201,
          title: "feat(tracker): emit links",
          url: "https://github.com/shepherdjerred/monorepo/pull/5201",
        },
      },
    },
    "/api/v1/builds/bld-trailer-2/source": {
      state: "available",
      data: {
        sha: "b".repeat(40),
        headline: "feat(artifacts): emit plan links",
        body: "Agent-Key: codex:trailer-sess-9\n",
        pullRequest: null,
      },
    },
    "/api/v1/builds/bld-pr-1": {
      deployments: [
        {
          id: "dep-tracker-prod-1",
          environmentId: "tracker/prod",
          serviceId: "tracker",
          status: "succeeded",
        },
      ],
    },
    "/api/v1/builds/bld-trailer-2": { deployments: [] },
  };
  const body = routes[url.pathname];
  return body === undefined
    ? Response.json({ error: "unexpected" }, { status: 404 })
    : Response.json(body);
}

function handleAgentsRequest(
  url: URL,
  rawBody: string,
  state: { upsertCalls: UpsertLinksPayload[]; sweepCalled: boolean },
): Response {
  if (url.pathname === "/trpc/links.byRef") {
    const query = LinksByRefQuerySchema.parse(
      JSON.parse(url.searchParams.get("input") ?? "{}"),
    );
    const links =
      query.kind === "pr" && query.refId === "shepherdjerred/monorepo#5201"
        ? [
            {
              id: PR_LINK_UUID,
              kind: "pr",
              refId: "shepherdjerred/monorepo#5201",
              agent: { key: "claude-code:pr-author-1" },
            },
          ]
        : [];
    return Response.json({ result: { data: { links, derivedLinks: [] } } });
  }
  if (url.pathname === "/trpc/agents.upsertLinks") {
    state.upsertCalls.push(UpsertLinksPayloadSchema.parse(JSON.parse(rawBody)));
    return Response.json({ result: { data: { ok: true } } });
  }
  if (url.pathname === "/trpc/ops.sweepStale") {
    state.sweepCalled = true;
    return Response.json({
      result: { data: { sweptCount: 1, sweptKeys: ["codex:stale-old"] } },
    });
  }
  return Response.json({ error: "unexpected" }, { status: 404 });
}

describe("extractAgentKeyFromText", () => {
  it("parses Agent-Key git commit trailers", () => {
    const message = [
      "feat(agents): wire canonical registry",
      "",
      "Signed-off-by: Agent",
      "Agent-Key: claude-code:sess-abc-123",
    ].join("\n");
    expect(extractAgentKeyFromText(message)).toBe("claude-code:sess-abc-123");
  });

  it("supports case-insensitive trailer names and deduplicates multiple trailers", () => {
    const message = [
      "fix: reconcile builds",
      "",
      "agent-key: codex:thread-1",
      "Agent-Key: claude-code:sess-2",
      "Agent-Key: codex:thread-1",
    ].join("\n");
    expect(extractAgentKeysFromText(message)).toEqual([
      "codex:thread-1",
      "claude-code:sess-2",
    ]);
  });

  it("returns null when missing or malformed", () => {
    expect(extractAgentKeyFromText("chore: plain commit")).toBeNull();
    expect(extractAgentKeyFromText("Agent-Key: not-a-valid-key")).toBeNull();
  });
});

describe("prRefCandidates", () => {
  it("builds owner/repo#N, #N, and N candidates from GitHub PR URLs", () => {
    expect(
      prRefCandidates(
        5201,
        "https://github.com/shepherdjerred/monorepo/pull/5201",
      ),
    ).toEqual(["shepherdjerred/monorepo#5201", "#5201", "5201"]);
    expect(prRefCandidates(42, null)).toEqual(["#42", "42"]);
  });
});

describe("reconcileAgentDelivery", () => {
  it("reconciles PR links, commit trailers, builds/deployments, and runs ops.sweepStale", async () => {
    const upsertCalls: UpsertLinksPayload[] = [];
    const state = { upsertCalls, sweepCalled: false };

    const mockFetch = (
      input: string | URL | Request,
      init?: RequestInit,
    ): Promise<Response> => {
      const url = requestUrl(input);
      const auth = new Headers(init?.headers).get("authorization");
      if (url.origin === "https://delivery.example.test") {
        expect(auth).toBe("Bearer delivery-tok");
        return Promise.resolve(handleDeliveryRequest(url));
      }
      if (url.origin === "https://agents.example.test") {
        expect(auth).toBe("Bearer agents-tok");
        const rawBody = typeof init?.body === "string" ? init.body : "{}";
        return Promise.resolve(handleAgentsRequest(url, rawBody, state));
      }
      return Promise.resolve(
        Response.json({ error: "unexpected" }, { status: 404 }),
      );
    };

    const result = await reconcileAgentDelivery({
      deliveryApiUrl: "https://delivery.example.test",
      deliveryToken: "delivery-tok",
      agentsApiUrl: "https://agents.example.test",
      agentsToken: "agents-tok",
      fetch: mockFetch,
    });

    expect(state.sweepCalled).toBe(true);
    expect(result).toEqual({
      buildsScanned: 2,
      deploymentsMatched: 1,
      linksUpserted: 2,
      sweptCount: 1,
      sweptKeys: ["codex:stale-old"],
    });
    expect(state.upsertCalls).toEqual([
      {
        agentKey: "claude-code:pr-author-1",
        source: "temporal",
        links: [
          {
            kind: "delivery",
            ref: "dep-tracker-prod-1",
            role: "transitive_creator",
            title: "tracker (tracker/prod)",
            url: "https://ci.example.test/100",
            status: "succeeded",
            source: "temporal",
            viaLinkId: PR_LINK_UUID,
            metadata: {
              buildId: "bld-pr-1",
              deploymentId: "dep-tracker-prod-1",
              environmentId: "tracker/prod",
              status: "succeeded",
              sourceRevision: "a".repeat(40),
              prNumber: 5201,
            },
          },
        ],
      },
      {
        agentKey: "codex:trailer-sess-9",
        source: "temporal",
        links: [
          {
            kind: "delivery",
            ref: "bld-trailer-2",
            role: "transitive_creator",
            title: "artifacts build",
            url: "https://ci.example.test/101",
            status: "verified",
            source: "temporal",
            metadata: {
              buildId: "bld-trailer-2",
              deploymentId: null,
              environmentId: null,
              status: "verified",
              sourceRevision: "b".repeat(40),
              prNumber: null,
            },
          },
        ],
      },
    ]);
  });
});
