import { Temporal } from "@js-temporal/polyfill";
import type {
  CiDashboardSample,
  CiTimingHistory,
} from "@shepherdjerred/ops-model/ci-dashboard.ts";
import {
  createTRPCClient,
  routerType,
  httpLink,
  TRPCClientError,
} from "@trpc/client";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { AlertService } from "#application/alert-service";
import type {
  AlertmanagerPort,
  MailPort,
  PreviewPort,
} from "#application/ports";
import { createApp } from "#server/app";
import { ChangeBus } from "#server/change-bus";
import { Metrics } from "#server/metrics";
import { SummarySchema, SystemStatusSchema } from "#shared/schema";
import type { AppRouter } from "#shared/trpc-contract";
import { readinessOnlyLedger, unexpected } from "#test-fixtures/alert-ledger";
import { FIXTURE_OPS_FACETS } from "#test-fixtures/ops-facets";
import { createOpsFixture } from "#test-fixtures/ops-services";
import { fixtureOpsIngest } from "#test-fixtures/ops-snapshot";
import {
  promotionFixture,
  redditOutreachPostsFixture,
} from "#test-fixtures/promotion";
import { fixtureReportIngestBatch } from "#test-fixtures/reports-fixture";

const INGEST_TOKEN = "test-ops-ingest-token-with-32-characters";
const NOW = Temporal.Instant.from("2026-09-24T12:00:00Z");

const TrpcErrorDataSchema = z.object({
  code: z.string().optional(),
  opsCode: z.string().optional(),
});

function parseTrpcErrorData(error: unknown) {
  expect(error).toBeInstanceOf(TRPCClientError);
  if (!(error instanceof TRPCClientError)) {
    throw new TypeError("Expected TRPCClientError");
  }
  const data: unknown = error.data;
  return TrpcErrorDataSchema.parse(data);
}

function createHubFixture(
  options: { readonly renovateGroupingEnabled?: () => Promise<boolean> } = {},
) {
  const clock = { now: () => NOW };
  const repository = readinessOnlyLedger();
  repository.purgeExpiredRecords = () =>
    Promise.resolve({ webhookDeliveries: 4, snapshotRuns: 2 });
  repository.listAlerts = () =>
    Promise.resolve({ items: [], nextCursor: null });
  repository.summary = () =>
    Promise.resolve(
      SummarySchema.parse({
        open: 1,
        resolved: 0,
        critical: 0,
        warning: 1,
        info: 0,
        silenced: 0,
        inhibited: 0,
        unprocessed: 0,
        lastReconciledAt: NOW.toString(),
      }),
    );
  repository.openCounts = () =>
    Promise.resolve({ open: 1, critical: 0, warning: 1 });
  repository.systemStatus = () =>
    Promise.resolve(
      SystemStatusSchema.parse({
        database: "ok",
        alertmanager: "ok",
        grafana: "ok",
        mail: "disabled",
        emailEnabled: false,
        pendingEmails: 0,
        failedEmails: 0,
        oldestPendingEmailAt: null,
        lastReconciledAt: NOW.toString(),
      }),
    );
  const alertmanager: AlertmanagerPort = { activeAlerts: unexpected };
  const mail: MailPort = { send: unexpected };
  const previews: PreviewPort = {
    previews: unexpected,
    health: unexpected,
  };
  const service = new AlertService({
    repository,
    alertmanager,
    mail,
    previews,
    clock,
    emailEnabled: false,
  });

  const opsFixture = createOpsFixture(clock);
  const metrics = new Metrics();
  const changes = new ChangeBus();
  let ciSample: CiDashboardSample | null = null;
  let ciTimings: CiTimingHistory | null = null;

  const app = createApp({
    service,
    changes,
    metrics,
    webhookToken: "test-webhook-token-with-32-characters",
    ops: opsFixture.ops,
    digests: opsFixture.digests,
    reports: opsFixture.reports,
    opsIngestToken: INGEST_TOKEN,
    ...options,
    ciDashboard: {
      clock,
      enabled: () => Promise.resolve(true),
      repository: {
        getSample: () =>
          Promise.resolve(
            ciSample === null
              ? null
              : { sample: ciSample, unavailableSources: [] },
          ),
        getTimings: () => Promise.resolve(ciTimings),
        storeSample: (sample) => {
          ciSample = sample;
          return Promise.resolve(true);
        },
        storeTimings: (timings) => {
          ciTimings = timings;
          return Promise.resolve(true);
        },
      },
    },
    promotionStatusUrl: "http://promotion.test.internal",
    promotionFetch: (input) => {
      const url =
        input instanceof URL
          ? input
          : new URL(typeof input === "string" ? input : input.url);
      if (url.pathname === "/api/v1/promotion") {
        return Promise.resolve(Response.json(promotionFixture));
      }
      if (url.pathname === "/api/v1/promotion/history") {
        return Promise.resolve(Response.json({ items: [], nextCursor: null }));
      }
      if (url.pathname === "/api/v1/promotion/reddit-posts") {
        return Promise.resolve(
          Response.json(
            redditOutreachPostsFixture(
              url.searchParams.get("runId"),
              url.searchParams.get("offset"),
            ),
          ),
        );
      }
      if (url.pathname === "/api/v1/promotion/news/2026-09-24") {
        return Promise.resolve(
          Response.json({ id: "2026-09-24", status: "draft" }),
        );
      }
      if (url.pathname === "/api/v1/promotion/news/review") {
        return Promise.resolve(Response.json({ ok: true }));
      }
      return Promise.resolve(
        Response.json({ error: "Not found" }, { status: 404 }),
      );
    },
    verifyHubOperator: async (request) =>
      request.headers.get("x-test-operator") === "ok"
        ? { login: "jerred@example.test" }
        : { status: 403, error: "Forbidden" },
    investigate: {
      series: {
        range: () =>
          Promise.resolve([
            {
              metric: { pod: "hub-0" },
              points: [[1_790_251_200, 0.42]],
            },
          ]),
        scalar: () => Promise.resolve(null),
      },
      loki: {
        queryLokiRange: () => Promise.resolve({ data: { result: [] } }),
      },
      tempo: {
        search: () => Promise.resolve({ truncated: false, traces: [] }),
        getTrace: () => Promise.resolve(null),
      },
    },
  });

  function makeClient(headers: Record<string, string> = {}) {
    return createTRPCClient({
      router: routerType<AppRouter>(),
      links: [
        httpLink({
          url: "http://hub.test/trpc",
          headers,
          fetch: async (input, init) => {
            const url =
              typeof input === "string"
                ? input
                : input instanceof URL
                  ? input.href
                  : input.url;
            const requestInit: RequestInit = {};
            if (init?.method !== undefined) requestInit.method = init.method;
            if (init?.headers !== undefined) {
              requestInit.headers = new Headers(init.headers);
            }
            if (typeof init?.body === "string") requestInit.body = init.body;
            const res = await app.request(url, requestInit);
            return {
              status: res.status,
              ok: res.ok,
              headers: res.headers,
              json: (): Promise<unknown> => res.json(),
              text: () => res.text(),
              body: null,
            };
          },
        }),
      ],
    });
  }

  return { app, changes, metrics, makeClient };
}

describe("Hub tRPC API beside REST", () => {
  it("ingests snapshots, serves ops reads, maps domain opsCodes, and records metrics", async () => {
    const { app, makeClient } = createHubFixture();
    const anon = makeClient();
    const machine = makeClient({ authorization: `Bearer ${INGEST_TOKEN}` });

    try {
      await anon.ops.snapshot.query();
      expect.unreachable("Expected snapshot_unavailable error");
    } catch (error) {
      const data = parseTrpcErrorData(error);
      expect(data.code).toBe("SERVICE_UNAVAILABLE");
      expect(data.opsCode).toBe("snapshot_unavailable");
    }

    const payload = {
      ...fixtureOpsIngest(NOW.subtract({ minutes: 1 }).toString()),
      facets: FIXTURE_OPS_FACETS,
    };
    await expect(anon.ops.ingestSnapshot.mutate(payload)).rejects.toThrow(
      /Unauthorized/,
    );

    const ingested = await machine.ops.ingestSnapshot.mutate(payload);
    expect(ingested.snapshotId.length).toBeGreaterThan(0);

    const snapshot = await anon.ops.snapshot.query({
      consumer: "web",
      includeExperiments: true,
    });
    expect(snapshot.schemaVersion).toBe(1);
    expect(snapshot.stale).toBe(false);

    const facets = await anon.ops.facets.query();
    expect(facets.facets.renovate).toBeDefined();

    const renovate = await anon.ops.facet.query({ key: "renovate" });
    expect(renovate.key).toBe("renovate");
    expect(renovate.data).not.toBeNull();

    const changesList = await anon.ops.changes.query({ limit: 10 });
    expect(Array.isArray(changesList.items)).toBe(true);

    const serviceDetail = await anon.ops.serviceDetail.query({
      id: "scout-for-lol",
    });
    expect(serviceDetail.service.id).toBe("scout-for-lol");

    try {
      await anon.ops.serviceDetail.query({ id: "does-not-exist" });
      expect.unreachable("Expected service_not_found error");
    } catch (error) {
      const data = parseTrpcErrorData(error);
      expect(data.code).toBe("NOT_FOUND");
      expect(data.opsCode).toBe("service_not_found");
    }

    const cursor = await anon.ops.putCursor.mutate({
      consumer: "web",
      seenSignalIds: ["sig-1"],
    });
    expect(cursor.seenCount).toBe(1);

    const review = await anon.ops.review.query({ kind: "weekly" });
    expect(review.kind).toBe("weekly");

    const restRes = await app.request("/api/v1/ops/facets");
    expect(restRes.status).toBe(200);

    const metricsRes = await app.request("/metrics");
    const metricsBody = await metricsRes.text();
    expect(metricsBody).toContain(
      'alert_dashboard_ops_ingest_total{result="unauthorized"} 1',
    );
    expect(metricsBody).toContain(
      'alert_dashboard_ops_ingest_total{result="accepted"} 1',
    );
    expect(metricsBody).toContain(
      'alert_dashboard_http_request_duration_seconds_count{method="GET",route="/api/v1/ops/facets",status="200"} 1',
    );
    expect(metricsBody).toContain(
      'alert_dashboard_trpc_requests_total{procedure="ops.snapshot",result="ok",type="query"} 1',
    );
  });

  it("reads the Renovate view flag on every request, and defaults to grouped", async () => {
    const byDefault = createHubFixture().makeClient();
    expect(await byDefault.ops.renovateView.query()).toEqual({ grouped: true });

    let enabled = false;
    const live = createHubFixture({
      renovateGroupingEnabled: () => Promise.resolve(enabled),
    }).makeClient();
    expect(await live.ops.renovateView.query()).toEqual({ grouped: false });
    enabled = true;
    expect(await live.ops.renovateView.query()).toEqual({ grouped: true });
  });

  it("serves reports, CI dashboard, retention, search, investigate, and promotion with matching auth guards", async () => {
    const { makeClient } = createHubFixture();
    const anon = makeClient();
    const machine = makeClient({ authorization: `Bearer ${INGEST_TOKEN}` });
    const operator = makeClient({ "x-test-operator": "ok" });

    const batch = fixtureReportIngestBatch(NOW);
    await expect(anon.reports.ingestRuns.mutate(batch)).rejects.toThrow(
      /Unauthorized/,
    );
    const reportIngest = await machine.reports.ingestRuns.mutate(batch);
    expect(reportIngest.accepted).toBeGreaterThan(0);

    const overview = await anon.reports.overview.query();
    expect(overview.schedules.length).toBeGreaterThan(0);
    const feed = await anon.reports.feed.query({ tab: "all", limit: 10 });
    expect(feed.items.length).toBeGreaterThan(0);

    const ciSample: CiDashboardSample = {
      sampledAt: NOW.toString(),
      queue: null,
      admission: null,
      jobs: null,
    };
    await expect(anon.ci.ingestSample.mutate(ciSample)).rejects.toThrow(
      /Unauthorized/,
    );
    expect(await machine.ci.ingestSample.mutate(ciSample)).toEqual({
      stored: true,
    });
    const ciState = await anon.ci.get.query();
    expect(ciState.enabled).toBe(true);
    await expect(anon.ci.getTimings.query()).rejects.toThrow(/Unauthorized/);
    expect(await machine.ci.getTimings.query()).toBeNull();

    await expect(anon.retention.purge.mutate()).rejects.toThrow(/Unauthorized/);
    expect(await machine.retention.purge.mutate()).toEqual({
      webhookDeliveries: 4,
      snapshotRuns: 2,
    });

    const rail = await anon.search.railStatus.query();
    expect(rail.consoles["hub"]?.count).toBe(1);
    const search = await anon.search.query.query({
      q: "scout",
      scope: "services",
    });
    expect(search.results.length).toBeGreaterThan(0);

    await expect(
      anon.investigate.metrics.query({ preset: "cpu" }),
    ).rejects.toThrow(/Forbidden/);
    const metricsRes = await operator.investigate.metrics.query({
      preset: "cpu",
    });
    expect(metricsRes.series).toHaveLength(1);
    const logsRes = await operator.investigate.logs.query({});
    expect(logsRes.entries).toEqual([]);
    const tracesRes = await operator.investigate.traces.query({});
    expect(tracesRes.traces).toEqual([]);

    const promo = await anon.promotion.overview.query();
    expect(promo.readAt).toBe(promotionFixture.readAt);
    const promoHistory = await anon.promotion.history.query({});
    expect(promoHistory.items).toEqual([]);
    await expect(
      anon.promotion.newsReview.mutate({ action: "list" }),
    ).rejects.toThrow(/Forbidden/);
    expect(
      await operator.promotion.newsReview.mutate({ action: "list" }),
    ).toEqual({ ok: true });
    expect(
      await operator.promotion.newsDraft.query({ date: "2026-09-24" }),
    ).toEqual({ id: "2026-09-24", status: "draft" });
  });

  it("streams live ChangeBus updates over events.live tRPC subscription", async () => {
    const { app, changes } = createHubFixture();
    const controller = new AbortController();
    const response = await app.request("/trpc/events.live", {
      headers: { accept: "text/event-stream" },
      signal: controller.signal,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");

    const reader = response.body?.getReader();
    expect(reader).toBeDefined();
    changes.publish("ops");
    let text = "";
    for (let i = 0; i < 6 && !text.includes('"reason":"ops"'); i += 1) {
      const chunk = await reader?.read();
      if (chunk === undefined || chunk.done) break;
      text += new TextDecoder().decode(chunk.value);
    }
    controller.abort();
    await reader?.cancel();
    expect(text).toContain('"reason":"ops"');
  });
});
