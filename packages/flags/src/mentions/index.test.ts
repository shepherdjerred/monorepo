import { describe, expect, test } from "vitest";
import { managedFlagInventory } from "@shepherdjerred/feature-flags/managed-flag-inventory.ts";
import { createFlagsApp } from "@shepherdjerred/flags/app.test-support.ts";
import { FlagStore } from "@shepherdjerred/flags/store.ts";
import { extractFlagEntityRefs, queryFlagMentions } from "./index.ts";

const flagWithIssue = managedFlagInventory.flags.find(
  (flag) =>
    flag.type === "boolean" &&
    flag.defaultOffExceptions?.some(
      (entry) => entry.environment === "prod" && entry.issue !== undefined,
    ),
);
if (flagWithIssue === undefined) {
  throw new Error("expected at least one prod flag with an exception issue");
}
const linkedDeployment = `${flagWithIssue.namespace}/prod`;
const rawLinkedExceptionIssue = flagWithIssue.defaultOffExceptions?.find(
  (entry) => entry.environment === "prod",
)?.issue;
if (rawLinkedExceptionIssue === undefined) {
  throw new Error("expected prod exception issue");
}
const linkedExceptionIssue: string = rawLinkedExceptionIssue;

const flagWithoutRefs = managedFlagInventory.flags.find(
  (flag) =>
    extractFlagEntityRefs(`${flag.namespace}/prod`, flag.key).length === 0,
);
if (flagWithoutRefs === undefined) {
  throw new Error("expected at least one flag without entity refs");
}

function mentionsTrpcPath(deployment: string, key: string): string {
  return `/trpc/flags.mentions?input=${encodeURIComponent(JSON.stringify({ deployment, key }))}`;
}

function mockPartialAndTimeoutFetch(
  url: string,
  init?: RequestInit,
): Promise<Response> {
  const parsed = new URL(url);
  if (parsed.origin === "http://tracker.internal") {
    return Promise.resolve(
      Response.json({
        ref: parsed.searchParams.get("ref"),
        kind: "tracker-issue",
        items: [
          {
            identifier: "AI-501",
            kind: "tracker-issue",
            title: "Partial result",
            status: "Todo",
            url: "https://tracker.tailnet-1a49.ts.net/issues/AI-501",
            reasons: ["mention"],
            snippet: `Mentions ${linkedExceptionIssue}`,
            updatedAt: "2026-12-20T10:00:00.000Z",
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
  return new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener(
      "abort",
      () => {
        reject(
          init.signal?.reason instanceof Error
            ? init.signal.reason
            : new Error("aborted"),
        );
      },
      { once: true },
    );
  });
}

describe("flag read-time mentions aggregation", () => {
  test("extracts canonical entity refs from scoped exception metadata and purpose", () => {
    const refs = extractFlagEntityRefs(linkedDeployment, flagWithIssue.key);
    expect(refs).toContain(linkedExceptionIssue);
    expect(extractFlagEntityRefs("scout/prod", "unknown_flag_key")).toEqual([]);
  });

  test("returns empty without querying upstreams when a flag has no linked refs", async () => {
    let called = false;
    const result = await queryFlagMentions(
      `${flagWithoutRefs.namespace}/prod`,
      flagWithoutRefs.key,
      20,
      {
        trackerApiUrl: "http://tracker.internal",
        incidentsApiUrl: "http://incidents.internal",
        fetch: () => {
          called = true;
          return Promise.resolve(Response.json({}));
        },
      },
    );
    expect(called).toBe(false);
    expect(result).toEqual({
      deployment: `${flagWithoutRefs.namespace}/prod`,
      key: flagWithoutRefs.key,
      refs: [],
      items: [],
      sources: [],
    });
  });

  test("queries Tracker and Incidents with localOnly=1, deduplicates items, and sorts newest first", async () => {
    const requestedUrls: string[] = [];
    const mockFetch = (url: string) => {
      requestedUrls.push(url);
      const parsed = new URL(url);
      expect(parsed.searchParams.get("localOnly")).toBe("1");
      if (parsed.origin === "http://tracker.internal") {
        expect(parsed.pathname).toBe("/api/mentions");
        return Promise.resolve(
          Response.json({
            ref: parsed.searchParams.get("ref"),
            kind: "tracker-issue",
            items: [
              {
                identifier: "AI-900",
                kind: "tracker-issue",
                title: "Rollout tracker",
                status: "In Progress",
                url: "https://tracker.tailnet-1a49.ts.net/issues/AI-900",
                reasons: ["relation"],
                snippet: null,
                updatedAt: "2026-12-20T10:00:00.000Z",
              },
              {
                identifier: "FM-42",
                kind: "forum-thread",
                title: "Discussion",
                status: "open",
                url: "https://tracker.tailnet-1a49.ts.net/forum/FM-42",
                reasons: ["mention"],
                snippet: `Tracking ${linkedExceptionIssue} rollout`,
                updatedAt: "2026-12-22T12:00:00.000Z",
              },
            ],
            sources: [
              { source: "tracker-issues", status: "ok", items: [] },
              { source: "tracker-forum", status: "ok", items: [] },
            ],
          }),
        );
      }
      expect(parsed.pathname).toBe("/mentions");
      return Promise.resolve(
        Response.json({
          ref: parsed.searchParams.get("ref"),
          kind: "tracker-issue",
          items: [
            {
              identifier: "INC-77",
              kind: "incident",
              title: "Flag regression",
              status: "resolved",
              url: "https://hub.tailnet-1a49.ts.net/incidents/INC-77",
              reasons: ["mention"],
              snippet: `Triggered during ${linkedExceptionIssue}`,
              updatedAt: "2026-12-21T08:00:00.000Z",
            },
            {
              identifier: "AI-900",
              kind: "tracker-issue",
              title: "Rollout tracker",
              status: "In Progress",
              url: "https://tracker.tailnet-1a49.ts.net/issues/AI-900",
              reasons: ["mention"],
              snippet: `Cross-referenced ${linkedExceptionIssue}`,
              updatedAt: "2026-12-23T09:00:00.000Z",
            },
          ],
          sources: [{ source: "incidents", status: "ok", items: [] }],
        }),
      );
    };

    const result = await queryFlagMentions(
      linkedDeployment,
      flagWithIssue.key,
      10,
      {
        trackerApiUrl: "http://tracker.internal/",
        incidentsApiUrl: "http://incidents.internal/",
        fetch: mockFetch,
      },
    );

    expect(requestedUrls.some((u) => u.includes("/api/mentions?"))).toBe(true);
    expect(requestedUrls.some((u) => u.includes("/mentions?"))).toBe(true);
    expect(result.items.map((item) => item.identifier)).toEqual([
      "AI-900",
      "FM-42",
      "INC-77",
    ]);
    expect(result.items[0]?.reasons).toEqual(["relation", "mention"]);
    expect(result.items[0]?.snippet).toContain(linkedExceptionIssue);
    expect(result.sources.every((source) => source.status === "ok")).toBe(true);
  });
});

describe("flag read-time mentions failures and tRPC", () => {
  test("preserves partial upstream unavailable statuses and timeouts", async () => {
    const result = await queryFlagMentions(
      linkedDeployment,
      flagWithIssue.key,
      20,
      {
        trackerApiUrl: "http://tracker.internal",
        incidentsApiUrl: "http://incidents.internal",
        timeoutMs: 25,
        fetch: mockPartialAndTimeoutFetch,
      },
    );

    expect(result.items.map((item) => item.identifier)).toEqual(["AI-501"]);
    expect(result.sources).toEqual([
      { source: "tracker-issues", status: "ok", items: [] },
      {
        source: "tracker-forum",
        status: "unavailable",
        error: "forum db timeout",
        items: [],
      },
      {
        source: "incidents",
        status: "unavailable",
        error: "Timed out after 25ms",
        items: [],
      },
    ]);
  });

  test("marks unconfigured upstreams as unavailable rather than silently empty", async () => {
    const result = await queryFlagMentions(
      linkedDeployment,
      flagWithIssue.key,
      20,
      {},
    );
    expect(result.refs).toContain(linkedExceptionIssue);
    expect(result.items).toEqual([]);
    expect(result.sources).toEqual([
      {
        source: "tracker",
        status: "unavailable",
        error: "TRACKER_API_URL is not configured",
        items: [],
      },
      {
        source: "incidents",
        status: "unavailable",
        error: "INCIDENTS_API_URL is not configured",
        items: [],
      },
    ]);
  });

  test("serves flags.mentions over authenticated tRPC and rejects unknown deployments", async () => {
    const store = FlagStore.open(":memory:");
    store.seedFromInventory({ kind: "system", id: "seed" });
    const app = createFlagsApp({
      store,
      auth: {
        machineToken: "machine-secret",
        operatorLogins: ["operator@example.com"],
        trustedProxyAddresses: ["100.64.0.1"],
        publicOrigin: "https://flags.example.test",
      },
      mentions: {
        trackerApiUrl: "http://tracker.internal",
        incidentsApiUrl: "http://incidents.internal",
        fetch: () =>
          Promise.resolve(
            Response.json({
              ref: linkedExceptionIssue,
              kind: "tracker-issue",
              items: [],
              sources: [{ source: "tracker-issues", status: "ok", items: [] }],
            }),
          ),
      },
    });
    const unauth = await app.request(
      mentionsTrpcPath(linkedDeployment, flagWithIssue.key),
    );
    expect(unauth.status).toBe(401);

    const ok = await app.request(
      mentionsTrpcPath(linkedDeployment, flagWithIssue.key),
      { headers: { authorization: "Bearer machine-secret" } },
    );
    expect(ok.status).toBe(200);
    const body = await ok.text();
    expect(body).toContain(linkedDeployment);
    expect(body).toContain(linkedExceptionIssue);

    const missing = await app.request(
      mentionsTrpcPath("nope/prod", flagWithIssue.key),
      { headers: { authorization: "Bearer machine-secret" } },
    );
    expect(missing.status).toBe(404);
  });
});
