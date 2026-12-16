import { describe, expect, test } from "vitest";
import { findSection } from "@shepherdjerred/ops-model/assemble.ts";
import {
  SOURCE_IDS,
  type SourceId,
} from "@shepherdjerred/ops-model/snapshot.ts";
import { register } from "#observability/metrics.ts";
import {
  buildOpsIngest,
  dedupeChanges,
  publishOpsIngest,
  recordSourceSuccesses,
  redactFailure,
  SOURCE_NOT_COLLECTED,
  triggerDigest,
  type OpsCollectorOutcome,
} from "./ops-publish.ts";

const now = new Date("2026-09-24T12:00:00.000Z");

function ok(source: SourceId): OpsCollectorOutcome {
  return {
    source,
    ok: true,
    result: {
      status: {
        source,
        ok: true,
        observedAt: now.toISOString(),
        durationMs: 5,
      },
      signals: [],
      metrics: [],
      changes: [],
    },
  };
}

function outcomes(
  failed: Partial<Record<SourceId, string>> = {},
): OpsCollectorOutcome[] {
  return SOURCE_IDS.map((source) => {
    const error = failed[source];
    return error === undefined ? ok(source) : { source, ok: false, error };
  });
}

describe("buildOpsIngest", () => {
  test("a failed source is unknown, redacted, and keeps its last success", () => {
    const ingest = buildOpsIngest({
      outcomes: outcomes({
        tracker: "tracker: HTTP 401 for key lin_api_supersecret",
      }),
      now,
      lastSuccess: new Map([["tracker", "2026-09-24T11:55:00.000Z"]]),
      secrets: ["lin_api_supersecret"],
    });
    const status = ingest.snapshot.sources.find((s) => s.source === "tracker");
    expect(status).toEqual({
      source: "tracker",
      ok: false,
      observedAt: now.toISOString(),
      durationMs: 0,
      error: "tracker: HTTP 401 for key ***",
      lastSuccessAt: "2026-09-24T11:55:00.000Z",
    });
    expect(findSection(ingest.snapshot, "work").severity).toBe("unknown");
    expect(
      ingest.snapshot.sources.find((s) => s.source === "alerts")?.lastSuccessAt,
    ).toBe(now.toISOString());
  });

  test("carries signals, metrics, and deduplicated changes", () => {
    const all = outcomes();
    const github = all.find((outcome) => outcome.source === "github");
    if (!github?.ok) {
      throw new Error("fixture");
    }
    const change = {
      source: "github" as const,
      externalId: "pr:1",
      kind: "merge" as const,
      title: "#1 merged",
      occurredAt: now.toISOString(),
    };
    github.result.signals.push({
      id: "github:pr:2",
      source: "github",
      section: "delivery",
      kind: "pull-request",
      severity: "info",
      needsMe: true,
      title: "#2 ready",
    });
    github.result.changes.push(change, { ...change, title: "duplicate" });
    const ingest = buildOpsIngest({
      outcomes: all,
      now,
      lastSuccess: new Map(),
      secrets: [],
    });
    expect(ingest.changes).toEqual([{ ...change, severity: "info" }]);
    expect(findSection(ingest.snapshot, "delivery").signals[0]?.needsMe).toBe(
      true,
    );
  });

  test("a source this workflow build does not report is a failed source", () => {
    const withoutTraces = outcomes().filter(
      (outcome) => outcome.source !== "traces",
    );
    const ingest = buildOpsIngest({
      outcomes: withoutTraces,
      now,
      lastSuccess: new Map(),
      secrets: [],
    });
    expect(
      ingest.snapshot.sources.find((status) => status.source === "traces"),
    ).toMatchObject({ ok: false, error: SOURCE_NOT_COLLECTED });
    expect(findSection(ingest.snapshot, "observability").severity).toBe(
      "unknown",
    );
    expect(ingest.snapshot.sources).toHaveLength(SOURCE_IDS.length);
  });

  test("a doubled source is a broken workflow contract", () => {
    expect(() =>
      buildOpsIngest({
        outcomes: [...outcomes(), ok("ai")],
        now,
        lastSuccess: new Map(),
        secrets: [],
      }),
    ).toThrow(/report each source once; duplicated ai/);
  });

  test("a legacy PostHog outcome satisfies the analytics source", () => {
    const legacy: OpsCollectorOutcome = {
      source: "posthog",
      ok: false,
      error: "analytics unavailable",
    };
    const ingest = buildOpsIngest({
      outcomes: [
        ...outcomes().filter((item) => item.source !== "analytics"),
        legacy,
      ],
      now,
      lastSuccess: new Map(),
      secrets: [],
    });
    expect(
      ingest.snapshot.sources.filter((item) => item.source === "analytics"),
    ).toEqual([
      {
        source: "analytics",
        ok: false,
        observedAt: now.toISOString(),
        durationMs: 0,
        error: "analytics unavailable",
      },
    ]);
    expect(() =>
      buildOpsIngest({
        outcomes: [...outcomes(), legacy],
        now,
        lastSuccess: new Map(),
        secrets: [],
      }),
    ).toThrow(/duplicated analytics/);
  });

  test("merges facets from successful source outcomes and extraFacets", () => {
    const all = outcomes({ tracker: "tracker unavailable" });
    const githubOutcome = all.find((outcome) => outcome.source === "github");
    if (!githubOutcome?.ok) {
      throw new Error("fixture");
    }
    githubOutcome.result.facets = {
      github: {
        openPrs: [],
        merged7d: [],
        mergesByAuthor7d: { derrej: 3 },
        rateLimits: { graphql: null, core: null },
      },
    };
    const ingest = buildOpsIngest({
      outcomes: all,
      now,
      lastSuccess: new Map(),
      secrets: [],
      extraFacets: {
        golink: {
          totalLinks: 2,
          countsByTier: { manual: 2 },
          links: [
            {
              slug: "hub",
              targetUrl: "https://hub.tailnet-1a49.ts.net",
              tier: "manual",
              clicks: 9,
            },
          ],
        },
      },
    });
    expect(ingest.facets?.github?.mergesByAuthor7d).toEqual({ derrej: 3 });
    expect(ingest.facets?.golink?.totalLinks).toBe(2);
    expect(ingest.facets?.tracker).toBeUndefined();
  });
});

describe("helpers", () => {
  test("redaction bounds length and flattens whitespace", () => {
    expect(redactFailure("a\n  b token12345", ["token12345"])).toBe("a b ***");
    expect(redactFailure("x".repeat(500), []).length).toBe(300);
  });

  test("dedupe keeps the first of each source and external id", () => {
    const base = {
      kind: "deploy" as const,
      title: "t",
      occurredAt: now.toISOString(),
    };
    expect(
      dedupeChanges([
        { ...base, source: "argocd", externalId: "a" },
        { ...base, source: "github", externalId: "a" },
        { ...base, source: "argocd", externalId: "a", title: "later" },
      ]).map(
        (change) => `${change.source}:${change.externalId}:${change.title}`,
      ),
    ).toEqual(["argocd:a:t", "github:a:t"]);
  });

  test("records successes in the freshness gauge", async () => {
    const lastSuccess = new Map<SourceId, string>();
    recordSourceSuccesses(outcomes({ ai: "down" }), lastSuccess);
    expect(lastSuccess.has("ai")).toBe(false);
    expect(lastSuccess.get("alerts")).toBe(now.toISOString());
    const text = await register.metrics();
    expect(text).toContain(
      `ops_snapshot_source_last_success_timestamp_seconds{source="alerts",component="temporal-worker"} ${String(now.getTime() / 1000)}`,
    );
  });
});

describe("delivery to the dashboard", () => {
  test("posts the ingest over tRPC with the bearer token and summarizes it", async () => {
    const calls: { url: string; auth: string | null; body: unknown }[] = [];
    const ingest = buildOpsIngest({
      outcomes: outcomes({ talos: "talosctl exited 1" }),
      now,
      lastSuccess: new Map(),
      secrets: [],
    });
    const summary = await publishOpsIngest({
      ingest,
      dashboardUrl: "http://alert-dashboard:7341",
      token: "ingest-token",
      fetchImpl: async (input, init) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        calls.push({
          url,
          auth: new Headers(init?.headers).get("authorization"),
          body: JSON.parse(typeof init?.body === "string" ? init.body : "{}"),
        });
        return Response.json({
          result: {
            data: { snapshotId: "snap-1", changesUpserted: 0, pruned: 0 },
          },
        });
      },
    });
    expect(calls[0]).toMatchObject({
      url: "http://alert-dashboard:7341/trpc/ops.ingestSnapshot",
      auth: "Bearer ingest-token",
      body: ingest,
    });
    expect(summary).toMatchObject({
      severity: "unknown",
      failedSources: ["talos"],
      signals: 0,
      changes: 0,
    });
  });

  test.each([
    { status: "sent", duplicate: false },
    { status: "skipped", duplicate: false },
    { status: "sent", duplicate: true },
  ])(
    "a digest trigger preserves $status and duplicate=$duplicate",
    async (outcome) => {
      const calls: { url: string; body: unknown }[] = [];
      const result = {
        kind: "weekly",
        periodKey: "weekly:2026-09-21",
        ...outcome,
      };
      await expect(
        triggerDigest({
          kind: "weekly",
          dashboardUrl: "http://alert-dashboard:7341",
          token: "t",
          fetchImpl: async (input, init) => {
            const url =
              typeof input === "string"
                ? input
                : input instanceof URL
                  ? input.href
                  : input.url;
            calls.push({
              url,
              body: JSON.parse(
                typeof init?.body === "string" ? init.body : "{}",
              ),
            });
            return Response.json({ result: { data: result } });
          },
        }),
      ).resolves.toEqual(result);
      expect(calls).toEqual([
        {
          url: "http://alert-dashboard:7341/trpc/ops.triggerDigest",
          body: { kind: "weekly" },
        },
      ]);
    },
  );

  test.each([
    undefined,
    { kind: "weekly" },
    {
      kind: "daily",
      periodKey: "daily:2026-09-24",
      status: "sent",
      duplicate: false,
    },
  ])("rejects an invalid or mismatched digest receipt", async (result) => {
    await expect(
      triggerDigest({
        kind: "weekly",
        dashboardUrl: "http://alert-dashboard:7341",
        token: "t",
        fetchImpl: async () => Response.json({ result: { data: result } }),
      }),
    ).rejects.toThrow();
  });

  test("a dashboard rejection propagates so the Activity retries", async () => {
    const ingest = buildOpsIngest({
      outcomes: outcomes(),
      now,
      lastSuccess: new Map(),
      secrets: [],
    });
    await expect(
      publishOpsIngest({
        ingest,
        dashboardUrl: "http://alert-dashboard:7341",
        token: "t",
        fetchImpl: async () =>
          Response.json(
            {
              error: {
                message: "Service unavailable",
                code: -32_603,
                data: { code: "SERVICE_UNAVAILABLE", httpStatus: 503 },
              },
            },
            { status: 503 },
          ),
      }),
    ).rejects.toThrow(/Service unavailable/);
  });
});
