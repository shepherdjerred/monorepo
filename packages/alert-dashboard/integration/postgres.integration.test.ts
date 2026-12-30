import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FACET_KEYS } from "@shepherdjerred/ops-model/facets.ts";
import {
  CiDashboardResponseSchema,
  type CiDashboardSample,
} from "@shepherdjerred/ops-model/ci-dashboard.ts";
import { Hono } from "hono";
import { z } from "zod";

import { PrismaCiDashboardRepository } from "#infrastructure/prisma-ci-dashboard-repository";
import { PrismaOpsRepository } from "#infrastructure/prisma-ops-repository";
import { registerCiDashboardRoutes } from "#server/ci-dashboard-routes";
import {
  AlertmanagerSnapshotAlertSchema,
  AlertmanagerWebhookSchema,
} from "#shared/schema";
import {
  epochNanosecondsToInstantText,
  fixedClock,
  InstantTextSchema,
} from "#shared/time";
import { readAnalyticsSiteCount } from "#test-fixtures/analytics-sites-registry";
import { FIXTURE_OPS_FACETS } from "#test-fixtures/ops-facets";
import { fixtureOpsIngest } from "#test-fixtures/ops-snapshot";
import {
  IndexRowSchema,
  input,
  nanoseconds,
  pgFixture,
  reconcileSnapshotAbsence,
  resetDatabase,
  setupPostgresFixture,
  teardownPostgresFixture,
  temporalFailureWebhook,
  webhook,
} from "./postgres-fixture.ts";
import { registerOpsRepositoryCases } from "./ops-repository-cases.ts";
import { registerWriteEfficiencyCases } from "./write-efficiency-cases.ts";
import {
  ignoresZeroDurationResolvedWithoutOpenOccurrence as assertIgnoresZeroDurationResolvedWithoutOpenOccurrence,
  keepsStaleResolutionOnPriorOccurrence as assertKeepsStaleResolutionOnPriorOccurrence,
  matchesRefreshedResolution as assertMatchesRefreshedResolution,
  resolvesOpenOccurrenceOnZeroDurationHeartbeat as assertResolvesOpenOccurrenceOnZeroDurationHeartbeat,
} from "./webhook-authority-cases.ts";

async function expectNormalizedIndexes(): Promise<void> {
  const indexes = IndexRowSchema.parse(
    await pgFixture.prisma.$queryRaw`
      SELECT indexname
      FROM pg_indexes
      WHERE schemaname = 'public'
        AND tablename IN (
          'AlertOccurrenceLabel',
          'WebhookDeliveryOccurrence'
        )
    `,
  );
  const names = indexes.map((row) => row.indexname);
  expect(names).toContain("AlertOccurrenceLabel_key_value_occurrenceId_idx");
  expect(names).toContain(
    "WebhookDeliveryOccurrence_occurrenceId_deliveryId_idx",
  );
}

async function expectOpenCounts(
  open: number,
  critical: number,
  warning: number,
): Promise<void> {
  expect(await pgFixture.repository.openCounts()).toEqual({
    open,
    critical,
    warning,
  });
}

beforeAll(setupPostgresFixture, 60_000);
beforeEach(resetDatabase);
afterAll(teardownPostgresFixture, 60_000);

registerOpsRepositoryCases();
registerWriteEfficiencyCases();

it("uses the ordering index to select the latest payload with a stable tie-break", async () => {
  const timestamp = "2026-09-24T11:05:00Z";
  const generatedAtNs = nanoseconds(timestamp);
  const payload = fixtureOpsIngest(timestamp).snapshot;
  const selected = { id: "b", generatedAtNs, receivedAtNs: generatedAtNs };
  await pgFixture.prisma.opsSnapshot.createMany({
    data: [
      { ...selected, id: "z", generatedAtNs: generatedAtNs - 1n },
      { ...selected, id: "a", receivedAtNs: generatedAtNs + 1n },
      selected,
    ].map((row) => ({ ...row, payload, severity: payload.severity })),
  });

  expect(await pgFixture.opsRepository.latestSnapshot()).toEqual({
    ...selected,
    snapshot: payload,
  });
  expect(
    await pgFixture.opsRepository.snapshotAtOrBefore(generatedAtNs),
  ).toEqual({
    ...selected,
    snapshot: payload,
  });
  expect(await pgFixture.opsRepository.latestSnapshotReceivedAtNs()).toBe(
    selected.receivedAtNs,
  );
  const plan = z.array(z.object({ "QUERY PLAN": z.string() })).parse(
    await pgFixture.prisma.$transaction(async (transaction) => {
      await transaction.$executeRaw`SET LOCAL enable_seqscan = off`;
      return transaction.$queryRaw`
        EXPLAIN SELECT "id", "generatedAtNs", "receivedAtNs", "payload"
        FROM "OpsSnapshot"
        ORDER BY "generatedAtNs" DESC, "id" DESC
        LIMIT 1 OFFSET 0
      `;
    }),
  );
  expect(plan.map((row) => row["QUERY PLAN"]).join("\n")).toContain(
    "OpsSnapshot_generatedAtNs_id_idx",
  );
});

describe("CI dashboard ingest and reads", () => {
  it("keeps newer samples and preserves last-known sources independently of timing history", async () => {
    const sampledAt = "2026-09-24T15:00:00Z";
    const nextSample = "2026-09-24T15:01:00Z";
    const token = "ci-fixture-token";
    const internal = "/internal/v1/ops/ci";
    const address = "/api/v1/ops/ci";
    const ciRepository = new PrismaCiDashboardRepository(pgFixture.prisma);
    let clock = fixedClock(nextSample);
    let enabled = true;
    const app = new Hono();
    registerCiDashboardRoutes(
      app,
      {
        repository: ciRepository,
        clock: { now: () => clock.now() },
        enabled: async () => enabled,
      },
      token,
    );
    const json = {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    };
    const baseline: CiDashboardSample = {
      sampledAt,
      queue: {
        sampledAt,
        paused: false,
        ready: 0,
        waitingOnDependencies: 0,
        running: 0,
        oldestQueuedPipelineCreatedAt: null,
      },
      admission: { sampledAt, compute: 0, gates: 2 },
      jobs: { sampledAt, partial: false, active: [], recent: [] },
    };
    const ingest = async (sample: CiDashboardSample) => {
      const response = await app.request(internal, {
        method: "POST",
        headers: json,
        body: JSON.stringify(sample),
      });
      expect(response.status).toBe(202);
      return response.json();
    };
    const read = async () => {
      const response = await app.request(address);
      return CiDashboardResponseSchema.parse(await response.json());
    };

    await expect(
      app.request(internal, { method: "POST" }),
    ).resolves.toMatchObject({ status: 401 });
    await expect(app.request(`${internal}/timings`)).resolves.toMatchObject({
      status: 401,
    });
    await expect(read()).resolves.toMatchObject({ sample: null });
    await expect(ingest(baseline)).resolves.toEqual({ stored: true });
    await expect(ingest(baseline)).resolves.toEqual({ stored: false });
    await expect(
      ingest({ ...baseline, sampledAt: nextSample, queue: null, jobs: null }),
    ).resolves.toEqual({ stored: true });
    await expect(ingest(baseline)).resolves.toEqual({ stored: false });

    const history = { sampledAt: nextSample, attempts: [] };
    const publishTimings = await app.request(`${internal}/timings`, {
      method: "POST",
      headers: json,
      body: JSON.stringify(history),
    });
    expect(publishTimings.status).toBe(202);
    const timings = await app.request(`${internal}/timings`, { headers: json });
    expect(await timings.json()).toEqual(history);
    expect(await read()).toMatchObject({
      sample: { ...baseline, sampledAt: nextSample },
      stale: false,
      unavailableSources: ["queue", "jobs"],
      estimates: { runs: {}, workflows: {} },
    });
    await expect(pgFixture.opsRepository.getAllFacets()).resolves.toMatchObject(
      {
        facets: {},
      },
    );

    clock = fixedClock("2026-09-24T15:03:01Z");
    await expect(read()).resolves.toMatchObject({ stale: true });
    enabled = false;
    expect(await read()).toMatchObject({ enabled: false, sample: null });
  });
});

describe("PostgreSQL email cancellation", () => {
  it("dry-runs and audits cancellation of only pending incident email", async () => {
    const incident = temporalFailureWebhook("fingerprint-temporal");
    await pgFixture.repository.ingestWebhook(
      input(incident, "2026-08-08T18:00:01Z"),
    );
    await pgFixture.repository.ingestWebhook(
      input(webhook("fingerprint-unrelated", "firing"), "2026-08-08T18:00:02Z"),
    );
    const cancellation = {
      alertname: "TemporalWorkflowFailed",
      fromNs: nanoseconds("2026-08-08T18:00:00Z"),
      toNs: nanoseconds("2026-08-08T18:01:00Z"),
      canceledAtNs: nanoseconds("2026-08-08T18:02:00Z"),
      canceledBy: "incident-operator",
      reason: "Scout retry amplification incident",
    };

    expect(
      await pgFixture.repository.cancelPendingEmails({
        ...cancellation,
        confirm: false,
      }),
    ).toMatchObject({ matched: 1, canceled: 0 });
    expect(
      await pgFixture.repository.pendingEmails(
        nanoseconds("2026-08-08T18:03:00Z"),
        10,
      ),
    ).toHaveLength(2);

    expect(
      await pgFixture.repository.cancelPendingEmails({
        ...cancellation,
        confirm: true,
      }),
    ).toMatchObject({ matched: 1, canceled: 1 });
    expect(
      await pgFixture.repository.pendingEmails(
        nanoseconds("2026-08-08T18:03:00Z"),
        10,
      ),
    ).toHaveLength(1);
    const canceled = await pgFixture.prisma.emailOutbox.findFirstOrThrow({
      where: { canceledAtNs: { not: null } },
    });
    expect(canceled.canceledBy).toBe("incident-operator");
    expect(canceled.cancellationReason).toBe(
      "Scout retry amplification incident",
    );
  });

  it("cancels every pending row in the window when no alertname is given", async () => {
    await pgFixture.repository.ingestWebhook(
      input(
        temporalFailureWebhook("fingerprint-temporal"),
        "2026-08-08T18:00:01Z",
      ),
    );
    await pgFixture.repository.ingestWebhook(
      input(webhook("fingerprint-unrelated", "firing"), "2026-08-08T18:00:02Z"),
    );
    const window = {
      fromNs: nanoseconds("2026-08-08T18:00:00Z"),
      toNs: nanoseconds("2026-08-08T18:01:00Z"),
      canceledAtNs: nanoseconds("2026-08-08T18:02:00Z"),
      canceledBy: "incident-operator",
      reason: "draining a stranded outbox",
    };

    // Targeting one alertname reaches only its own row, which is what leaves
    // everything else stranded.
    expect(
      await pgFixture.repository.cancelPendingEmails({
        ...window,
        alertname: "TemporalWorkflowFailed",
        confirm: false,
      }),
    ).toMatchObject({ matched: 1 });

    // Omitting it reaches both.
    expect(
      await pgFixture.repository.cancelPendingEmails({
        ...window,
        confirm: true,
      }),
    ).toMatchObject({ matched: 2, canceled: 2 });
    expect(
      await pgFixture.repository.pendingEmails(
        nanoseconds("2026-08-08T18:03:00Z"),
        10,
      ),
    ).toHaveLength(0);
  });

  it("does not cancel an email after the sender claims it", async () => {
    const incident = temporalFailureWebhook("fingerprint-claimed");
    await pgFixture.repository.ingestWebhook(
      input(incident, "2026-08-08T18:00:01Z"),
    );
    const claimed = await pgFixture.repository.claimPendingEmails(
      nanoseconds("2026-08-08T18:01:00Z"),
      10,
      nanoseconds("2026-08-08T18:01:00Z"),
    );
    expect(claimed).toHaveLength(1);

    await expect(
      pgFixture.repository.cancelPendingEmails({
        alertname: "TemporalWorkflowFailed",
        fromNs: nanoseconds("2026-08-08T18:00:00Z"),
        toNs: nanoseconds("2026-08-08T18:01:00Z"),
        canceledAtNs: nanoseconds("2026-08-08T18:02:00Z"),
        canceledBy: "incident-operator",
        reason: "sender claim wins",
        confirm: true,
      }),
    ).resolves.toMatchObject({ matched: 0, canceled: 0 });
  });

  it("reclaims expired claims and rejects the stale sender", async () => {
    const incident = temporalFailureWebhook("fingerprint-reclaim");
    await pgFixture.repository.ingestWebhook(
      input(incident, "2026-08-08T18:00:01Z"),
    );
    const first = await pgFixture.repository.claimPendingEmails(
      nanoseconds("2026-08-08T18:01:00Z"),
      10,
      nanoseconds("2026-08-08T18:01:00Z"),
    );
    const firstClaim = first[0];
    if (firstClaim === undefined) throw new Error("expected initial claim");
    await pgFixture.prisma.emailOutbox.update({
      where: { id: firstClaim.id },
      data: { sendingAtNs: nanoseconds("2026-08-08T17:54:00Z") },
    });

    const reclaimed = await pgFixture.repository.claimPendingEmails(
      nanoseconds("2026-08-08T18:06:00Z"),
      10,
      nanoseconds("2026-08-08T18:06:00Z"),
    );
    const reclaimedClaim = reclaimed[0];
    if (reclaimedClaim === undefined) throw new Error("expected reclaim");
    expect(reclaimedClaim.sendClaimId).not.toBe(firstClaim.sendClaimId);
    await expect(
      pgFixture.repository.markEmailSent({
        id: firstClaim.id,
        sendClaimId: firstClaim.sendClaimId,
        sentAtNs: nanoseconds("2026-08-08T18:00:01Z"),
      }),
    ).rejects.toThrow("Email send claim changed before success");
    await pgFixture.repository.markEmailSent({
      id: reclaimedClaim.id,
      sendClaimId: reclaimedClaim.sendClaimId,
      sentAtNs: nanoseconds("2026-08-08T18:00:02Z"),
    });
  });
});

describe("PostgreSQL alert ledger", () => {
  it("serializes concurrent webhook retries into one lifecycle and one email", async () => {
    const delivery = input(
      webhook("fingerprint-concurrent", "firing"),
      "2026-08-08T18:00:01Z",
    );
    const results = await Promise.all([
      pgFixture.repository.ingestWebhook(delivery),
      pgFixture.repository.ingestWebhook(delivery),
    ]);
    expect(results.filter((result) => result.emailQueued)).toHaveLength(1);
    const summary = await pgFixture.repository.summary();
    expect(summary.open).toBe(1);
    expect(summary.warning).toBe(1);
    const alerts = await pgFixture.repository.listAlerts({ limit: 10 });
    const id = alerts.items[0]?.id;
    if (id === undefined) throw new Error("expected one occurrence");
    const detail = await pgFixture.repository.getAlert({ id, limit: 1 });
    expect(detail?.events.map((event) => event.type)).toEqual(["opened"]);
    expect(detail?.deliveries).toHaveLength(1);
    expect(detail?.deliveries[0]?.truncatedAlerts).toBe(0);
    expect(detail?.deliveriesNextCursor).not.toBeNull();
    if (detail === null) throw new Error("expected alert detail");
    if (detail.deliveriesNextCursor === null)
      throw new Error("expected a delivery evidence cursor");
    const olderEvidence = await pgFixture.repository.getAlert({
      id,
      cursor: detail.deliveriesNextCursor,
      limit: 1,
    });
    expect(olderEvidence?.deliveries).toHaveLength(1);
    expect(olderEvidence?.deliveries[0]?.id).not.toBe(detail.deliveries[0]?.id);
    expect(olderEvidence?.deliveriesNextCursor).toBeNull();
    expect(
      await pgFixture.repository.pendingEmails(
        nanoseconds("2026-08-08T18:01:00Z"),
        10,
      ),
    ).toHaveLength(1);
  });

  it("serializes concurrent snapshot and webhook discovery", async () => {
    const snapshot = AlertmanagerSnapshotAlertSchema.parse({
      annotations: { summary: "Concurrent observation" },
      endsAt: "0001-01-01T00:00:00Z",
      fingerprint: "fingerprint-cross-source-concurrent",
      startsAt: "2026-08-08T18:00:00Z",
      generatorURL: "",
      labels: { alertname: "ConcurrentAlert", severity: "warning" },
      status: { inhibitedBy: [], silencedBy: [], state: "active" },
    });
    const observedAt = nanoseconds("2026-08-08T18:00:01Z");

    const [webhookResult, snapshotResult] = await Promise.all([
      pgFixture.repository.ingestWebhook(
        input(
          webhook(
            "fingerprint-cross-source-concurrent",
            "firing",
            "2026-08-08T18:00:00Z",
          ),
          "2026-08-08T18:00:01Z",
        ),
      ),
      pgFixture.repository.reconcileSnapshot({
        alerts: [snapshot],
        startedAtNs: observedAt,
        completedAtNs: observedAt,
        missingGraceNs: 300_000_000_000n,
      }),
    ]);

    expect(webhookResult.opened + snapshotResult.opened).toBe(1);
    const summary = await pgFixture.repository.summary();
    expect(summary.open).toBe(1);
    const alerts = await pgFixture.repository.listAlerts({ limit: 10 });
    expect(alerts.items).toHaveLength(1);
    const id = alerts.items[0]?.id;
    if (id === undefined) throw new Error("expected concurrent occurrence");
    const detail = await pgFixture.repository.getAlert({ id, limit: 10 });
    expect(detail?.events.map((event) => event.type)).toEqual(["opened"]);
    expect(detail?.deliveries).toHaveLength(1);
  });

  it("keeps refreshed start times in one open lifecycle", async () => {
    const fingerprint = "fingerprint-refreshed-start";
    await pgFixture.repository.ingestWebhook(
      input(
        webhook(fingerprint, "firing", "2026-08-08T18:00:00Z"),
        "2026-08-08T18:00:01Z",
      ),
    );
    await pgFixture.repository.ingestWebhook(
      input(
        webhook(fingerprint, "firing", "2026-08-08T18:05:00Z"),
        "2026-08-08T18:05:01Z",
      ),
    );
    const refreshedSnapshot = AlertmanagerSnapshotAlertSchema.parse({
      annotations: { summary: "Refreshed snapshot observation" },
      endsAt: "0001-01-01T00:00:00Z",
      fingerprint,
      startsAt: "2026-08-08T18:07:00Z",
      generatorURL: "",
      labels: { alertname: "DiskFull", severity: "warning" },
      status: {
        inhibitedBy: [],
        silencedBy: ["silence-refreshed-start"],
        state: "suppressed",
      },
    });
    await pgFixture.repository.reconcileSnapshot({
      alerts: [refreshedSnapshot],
      startedAtNs: nanoseconds("2026-08-08T18:07:01Z"),
      completedAtNs: nanoseconds("2026-08-08T18:07:01Z"),
      missingGraceNs: 300_000_000_000n,
    });
    const refreshed = await pgFixture.repository.listAlerts({ limit: 10 });
    expect(refreshed.items).toHaveLength(1);
    expect(refreshed.items[0]?.openedAt).toBe(
      InstantTextSchema.parse("2026-08-08T18:00:00Z"),
    );
    expect(refreshed.items[0]?.suppressionState).toBe("silenced");
    const suppressedSummary = await pgFixture.repository.summary();
    expect(suppressedSummary.warning).toBe(0);
    expect(suppressedSummary.open).toBe(0);
    expect(suppressedSummary.silenced).toBe(1);
    await expectOpenCounts(0, 0, 0);
    await pgFixture.repository.ingestWebhook(
      input(
        webhook(fingerprint, "resolved", "2026-08-08T18:10:00Z"),
        "2026-08-08T18:10:01Z",
      ),
    );

    const resolved = await pgFixture.repository.listAlerts({ limit: 10 });
    expect(resolved.items).toHaveLength(1);
    expect(resolved.items[0]?.lifecycleState).toBe("resolved");
    expect(resolved.items[0]?.openedAt).toBe(
      InstantTextSchema.parse("2026-08-08T18:00:00Z"),
    );
    const resolvedId = resolved.items[0]?.id;
    if (resolvedId === undefined)
      throw new Error("expected resolved occurrence");
    const detail = await pgFixture.repository.getAlert({
      id: resolvedId,
      limit: 10,
    });
    expect(detail?.deliveries).toHaveLength(3);
    await expectOpenCounts(0, 0, 0);

    await pgFixture.repository.ingestWebhook(
      input(
        webhook(fingerprint, "firing", "2026-08-08T19:00:00Z"),
        "2026-08-08T19:00:01Z",
      ),
    );
    const reopened = await pgFixture.repository.listAlerts({ limit: 10 });
    expect(reopened.items).toHaveLength(2);
    expect(
      reopened.items.filter(
        (occurrence) => occurrence.lifecycleState === "open",
      ),
    ).toHaveLength(1);
    await expectOpenCounts(1, 0, 1);
  });

  it("handles reordered resolve and fire deliveries without reopening or emailing", async () => {
    await pgFixture.repository.ingestWebhook(
      input(
        webhook("fingerprint-reordered", "resolved"),
        "2026-08-08T18:10:01Z",
      ),
    );
    const lateFire = await pgFixture.repository.ingestWebhook(
      input(webhook("fingerprint-reordered", "firing"), "2026-08-08T18:11:00Z"),
    );
    expect(lateFire.emailQueued).toBe(false);
    const alerts = await pgFixture.repository.listAlerts({ limit: 10 });
    expect(alerts.items[0]?.lifecycleState).toBe("resolved");
    expect(alerts.items[0]?.resolutionSource).toBe("webhook");
  });
});

describe("PostgreSQL alert ledger receiver email suppression", () => {
  it("persists Alertmanager truncation evidence on webhook deliveries without sending truncation-only emails", async () => {
    const payload = AlertmanagerWebhookSchema.parse({
      ...webhook("fingerprint-truncated", "firing"),
      truncatedAlerts: 37,
    });
    const first = await pgFixture.repository.ingestWebhook(
      input(payload, "2026-08-08T18:00:01Z", true),
    );
    expect(first.emailQueued).toBe(true);
    const alerts = await pgFixture.repository.listAlerts({ limit: 10 });
    const id = alerts.items[0]?.id;
    if (id === undefined) throw new Error("expected a truncated occurrence");

    const detail = await pgFixture.repository.getAlert({ id, limit: 10 });

    expect(detail?.deliveries[0]?.truncatedAlerts).toBe(37);
    const repeat = await pgFixture.repository.ingestWebhook(
      input(payload, "2026-08-08T18:00:02Z", true),
    );
    expect(repeat.emailQueued).toBe(false);
    const outbox = await pgFixture.prisma.emailOutbox.findMany({
      orderBy: { createdAtNs: "asc" },
      select: { occurrenceIds: true },
    });
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.occurrenceIds).toEqual([id]);
  });

  it("suppresses incident emails for alerts-ledger-only receiver deliveries while still persisting ledger occurrences", async () => {
    const payload = AlertmanagerWebhookSchema.parse({
      ...webhook("fingerprint-ledger-only", "firing"),
      receiver: "alerts-ledger-only",
      truncatedAlerts: 5,
    });
    const result = await pgFixture.repository.ingestWebhook(
      input(payload, "2026-08-08T18:00:01Z", true),
    );
    expect(result).toMatchObject({
      opened: 1,
      resolved: 0,
      emailQueued: false,
    });
    const alerts = await pgFixture.repository.listAlerts({ limit: 10 });
    expect(alerts.items).toHaveLength(1);
    expect(
      await pgFixture.prisma.emailOutbox.findMany({ select: { id: true } }),
    ).toEqual([]);
    const row = await pgFixture.prisma.alertOccurrence.findFirst({
      where: { fingerprint: "fingerprint-ledger-only" },
      select: { firstNotifiedAtNs: true },
    });
    expect(row?.firstNotifiedAtNs).toBeNull();
  });
});

describe("PostgreSQL snapshot reconciliation", () => {
  it("serializes a firing webhook with an older snapshot absence pass", async () => {
    const fingerprint = "fingerprint-overlapping-absence";
    const alert = AlertmanagerSnapshotAlertSchema.parse({
      annotations: { summary: "Overlapping observation" },
      endsAt: "0001-01-01T00:00:00Z",
      fingerprint,
      startsAt: "2026-08-08T18:00:00Z",
      generatorURL: "",
      labels: { alertname: "OverlappingAlert", severity: "warning" },
      status: { inhibitedBy: [], silencedBy: [], state: "active" },
    });
    const start = nanoseconds("2026-08-08T18:00:00Z");
    const minute = 60_000_000_000n;
    await pgFixture.repository.reconcileSnapshot({
      alerts: [alert],
      startedAtNs: start,
      completedAtNs: start,
      missingGraceNs: 5n * minute,
    });
    await pgFixture.repository.reconcileSnapshot({
      alerts: [],
      startedAtNs: start + minute,
      completedAtNs: start + minute,
      missingGraceNs: 5n * minute,
    });
    await Promise.all([
      pgFixture.repository.ingestWebhook(
        input(
          webhook(fingerprint, "firing", "2026-08-08T18:07:00Z", "warning"),
          "2026-08-08T18:07:01Z",
          false,
        ),
      ),
      pgFixture.repository.reconcileSnapshot({
        alerts: [],
        startedAtNs: start + 6n * minute,
        completedAtNs: start + 8n * minute,
        missingGraceNs: 5n * minute,
      }),
    ]);

    const alerts = await pgFixture.repository.listAlerts({ limit: 10 });
    expect(alerts.items).toHaveLength(1);
    expect(alerts.items[0]?.lifecycleState).toBe("open");
    const id = alerts.items[0]?.id;
    if (id === undefined) throw new Error("expected overlapping occurrence");
    const detail = await pgFixture.repository.getAlert({ id, limit: 10 });
    const resolvedIndex =
      detail?.events.findIndex((event) => event.type === "resolved") ?? -1;
    if (resolvedIndex >= 0)
      expect(detail?.events.at(resolvedIndex + 1)).toMatchObject({
        type: "opened",
        source: "webhook",
      });
  });

  it("reconciles absences after the grace period and reopens only reconciled resolutions", async () => {
    const alert = AlertmanagerSnapshotAlertSchema.parse({
      annotations: { summary: "Short observation" },
      endsAt: "0001-01-01T00:00:00Z",
      fingerprint: "fingerprint-snapshot",
      startsAt: "2026-08-08T18:00:00Z",
      generatorURL: "",
      labels: {
        alertname: "SnapshotOnly",
        namespace: "ops",
        severity: "warning",
      },
      status: { inhibitedBy: [], silencedBy: [], state: "active" },
    });
    const minute = 60_000_000_000n;
    const start = nanoseconds("2026-08-08T18:00:00Z");
    await reconcileSnapshotAbsence(alert, start);
    const alerts = await pgFixture.repository.listAlerts({ limit: 10 });
    expect(alerts.items[0]?.lifecycleState).toBe("resolved");
    expect(alerts.items[0]?.resolutionSource).toBe("reconciled");
    expect(
      await pgFixture.repository.pendingEmails(start + 8n * minute, 10),
    ).toHaveLength(0);

    await pgFixture.repository.ingestWebhook(
      input(
        webhook(
          "fingerprint-snapshot",
          "firing",
          "2026-08-08T18:08:00Z",
          "warning",
        ),
        "2026-08-08T18:08:01Z",
        false,
      ),
    );
    const afterReopen = await pgFixture.repository.listAlerts({ limit: 10 });
    const reopened = afterReopen.items.find(
      (item) => item.fingerprint === "fingerprint-snapshot",
    );
    if (reopened === undefined) throw new Error("expected reopened occurrence");
    expect(reopened.lifecycleState).toBe("open");
    expect(reopened.resolvedAt).toBeNull();
    expect(reopened.resolutionSource).toBeNull();
    const reopenedDetail = await pgFixture.repository.getAlert({
      id: reopened.id,
      limit: 100,
    });
    expect(reopenedDetail?.events.at(-1)).toMatchObject({
      type: "opened",
      source: "webhook",
    });
    expect(
      await pgFixture.repository.pendingEmails(start + 9n * minute, 10),
    ).toHaveLength(0);

    await pgFixture.repository.ingestWebhook(
      input(
        webhook("fingerprint-webhook-authoritative", "resolved"),
        "2026-08-08T18:10:01Z",
      ),
    );
    const authoritativeSnapshot = AlertmanagerSnapshotAlertSchema.parse({
      ...alert,
      fingerprint: "fingerprint-webhook-authoritative",
      labels: { ...alert.labels, alertname: "WebhookAuthoritative" },
    });
    await pgFixture.repository.reconcileSnapshot({
      alerts: [alert, authoritativeSnapshot],
      startedAtNs: start + 10n * minute,
      completedAtNs: start + 10n * minute,
      missingGraceNs: 5n * minute,
    });
    const afterAuthoritativeSnapshot = await pgFixture.repository.listAlerts({
      limit: 10,
    });
    const authoritative = afterAuthoritativeSnapshot.items.find(
      (item) => item.fingerprint === "fingerprint-webhook-authoritative",
    );
    if (authoritative === undefined)
      throw new Error("expected webhook-resolved occurrence");
    expect(authoritative.lifecycleState).toBe("resolved");
    expect(authoritative.resolutionSource).toBe("webhook");
  });
});

describe("PostgreSQL queries and outbox", () => {
  it("supports lifecycle pagination, indexed label queries, outbox transitions, and raw retention", async () => {
    await pgFixture.repository.ingestWebhook(
      input(webhook("fingerprint-a", "firing"), "2026-08-08T18:00:01Z"),
    );
    await pgFixture.repository.ingestWebhook(
      input(
        webhook("fingerprint-b", "firing", "2026-08-08T19:00:00Z"),
        "2026-08-08T19:00:01Z",
      ),
    );
    const first = await pgFixture.repository.listAlerts({
      limit: 1,
      label: { namespace: "storage" },
    });
    expect(first.items).toHaveLength(1);
    expect(first.nextCursor).not.toBeNull();
    if (first.nextCursor === null)
      throw new Error("expected a pagination cursor");
    const second = await pgFixture.repository.listAlerts({
      limit: 1,
      cursor: first.nextCursor,
    });
    expect(second.items).toHaveLength(1);
    const pending = await pgFixture.repository.pendingEmails(
      nanoseconds("2026-08-08T20:00:00Z"),
      10,
    );
    expect(pending).toHaveLength(2);
    expect(pending[0]?.plainBody).toContain("Disk is full");
    const claimed = await pgFixture.repository.claimPendingEmails(
      nanoseconds("2026-08-08T20:00:00Z"),
      1,
      nanoseconds("2026-08-08T20:00:01Z"),
    );
    expect(claimed).toHaveLength(1);
    const claimedEmail = claimed[0];
    if (claimedEmail === undefined) throw new Error("expected pending email");
    expect(claimedEmail.plainBody).toContain("Disk is full");
    const pendingStatus = await pgFixture.repository.systemStatus(
      true,
      nanoseconds("2026-08-08T20:00:00Z"),
    );
    expect(pendingStatus.oldestPendingEmailAt).toBe(
      InstantTextSchema.parse("2026-08-08T18:00:01Z"),
    );
    await pgFixture.repository.markEmailSent({
      id: claimedEmail.id,
      sendClaimId: claimedEmail.sendClaimId,
      sentAtNs: nanoseconds("2026-08-08T20:01:00Z"),
    });
    expect(
      await pgFixture.repository.pendingEmails(
        nanoseconds("2026-08-08T20:02:00Z"),
        10,
      ),
    ).toHaveLength(1);
    const afterSendStatus = await pgFixture.repository.systemStatus(
      true,
      nanoseconds("2026-08-08T20:02:00Z"),
    );
    expect(afterSendStatus.oldestPendingEmailAt).toBe(
      InstantTextSchema.parse("2026-08-08T19:00:01Z"),
    );
    expect(
      await pgFixture.repository.purgeExpiredRecords({
        nowNs: nanoseconds("2026-08-08T21:00:00Z"),
        snapshotRunCutoffNs: nanoseconds("2026-08-08T21:00:00Z"),
      }),
    ).toEqual({ webhookDeliveries: 2, snapshotRuns: 0 });
    await expectNormalizedIndexes();
  });
  it("reports the latest successful reconciliation separately from later failures", async () => {
    const successAt = nanoseconds("2026-08-08T18:00:01Z");
    await pgFixture.repository.reconcileSnapshot({
      alerts: [],
      startedAtNs: nanoseconds("2026-08-08T18:00:00Z"),
      completedAtNs: successAt,
      missingGraceNs: 300_000_000_000n,
    });
    await pgFixture.repository.recordSnapshotFailure(
      nanoseconds("2026-08-08T18:01:00Z"),
      nanoseconds("2026-08-08T18:01:01Z"),
      "Alertmanager unavailable",
    );
    const status = await pgFixture.repository.systemStatus(
      false,
      nanoseconds("2026-08-08T18:01:02Z"),
    );
    expect(status.alertmanager).toBe("error");
    expect(status.lastReconciledAt).toBe(
      epochNanosecondsToInstantText(successAt),
    );
  });

  it("projects delivery scalars with cursor pagination and single-pass summary counts", async () => {
    const fingerprint = "fingerprint-scalar-deliveries";
    await pgFixture.repository.ingestWebhook(
      input(webhook(fingerprint, "firing"), "2026-08-08T18:00:01Z", false),
    );
    await pgFixture.repository.ingestWebhook(
      input(webhook(fingerprint, "firing"), "2026-08-08T18:00:02Z", false),
    );
    await pgFixture.repository.ingestWebhook(
      input(webhook(fingerprint, "firing"), "2026-08-08T18:00:03Z", false),
    );
    const listed = await pgFixture.repository.listAlerts({ limit: 10 });
    const occurrenceId = listed.items[0]?.id;
    if (occurrenceId === undefined) throw new Error("expected occurrence");

    const deliveries = await pgFixture.prisma.webhookDelivery.findMany({
      orderBy: { receivedAtNs: "desc" },
      select: { id: true },
    });
    const middleDeliveryId = deliveries[1]?.id;
    if (middleDeliveryId === undefined)
      throw new Error("expected middle delivery");
    await pgFixture.prisma.$executeRaw`
      UPDATE "WebhookDelivery"
      SET "rawPayload" = NULL
      WHERE "id" = ${middleDeliveryId}
    `;

    const firstPage = await pgFixture.repository.getAlert({
      id: occurrenceId,
      limit: 2,
    });
    expect(firstPage?.deliveries).toHaveLength(2);
    expect(
      firstPage?.deliveries.map((entry) => entry.rawPayloadRetained),
    ).toEqual([true, false]);
    expect(firstPage?.deliveriesNextCursor).toBe(middleDeliveryId);
    const nextDeliveryCursor = firstPage?.deliveriesNextCursor ?? null;
    if (nextDeliveryCursor === null)
      throw new Error("expected delivery cursor");

    const secondPage = await pgFixture.repository.getAlert({
      id: occurrenceId,
      cursor: nextDeliveryCursor,
      limit: 2,
    });
    expect(secondPage?.deliveries).toHaveLength(1);
    expect(secondPage?.deliveries[0]?.rawPayloadRetained).toBe(true);
    expect(secondPage?.deliveriesNextCursor).toBeNull();

    await pgFixture.repository.reconcileSnapshot({
      alerts: [
        AlertmanagerSnapshotAlertSchema.parse({
          annotations: { summary: "Critical active" },
          endsAt: "0001-01-01T00:00:00Z",
          fingerprint: "fp-critical",
          startsAt: "2026-08-08T18:01:00Z",
          generatorURL: "",
          labels: { alertname: "CriticalAlert", severity: "critical" },
          status: { inhibitedBy: [], silencedBy: [], state: "active" },
        }),
        AlertmanagerSnapshotAlertSchema.parse({
          annotations: { summary: "Inhibited warning" },
          endsAt: "0001-01-01T00:00:00Z",
          fingerprint: "fp-inhibited",
          startsAt: "2026-08-08T18:01:00Z",
          generatorURL: "",
          labels: { alertname: "InhibitedAlert", severity: "warning" },
          status: {
            inhibitedBy: ["fp-critical"],
            silencedBy: [],
            state: "suppressed",
          },
        }),
        AlertmanagerSnapshotAlertSchema.parse({
          annotations: { summary: "Unprocessed alert" },
          endsAt: "0001-01-01T00:00:00Z",
          fingerprint: "fp-unprocessed",
          startsAt: "2026-08-08T18:01:00Z",
          generatorURL: "",
          labels: { alertname: "UnprocessedAlert", severity: "warning" },
          status: { inhibitedBy: [], silencedBy: [], state: "unprocessed" },
        }),
      ],
      startedAtNs: nanoseconds("2026-08-08T18:01:00Z"),
      completedAtNs: nanoseconds("2026-08-08T18:01:01Z"),
      missingGraceNs: 300_000_000_000n,
    });

    const summary = await pgFixture.repository.summary();
    expect(summary).toMatchObject({
      open: 2,
      resolved: 0,
      critical: 1,
      warning: 1,
      info: 0,
      silenced: 0,
      inhibited: 1,
      unprocessed: 1,
    });
  });
});
describe("PostgreSQL webhook authority", () => {
  it("matches a refreshed-start resolution to its reconciled occurrence", async () => {
    await assertMatchesRefreshedResolution();
  });
  it("keeps a stale resolution on the prior same-fingerprint occurrence", async () => {
    await assertKeepsStaleResolutionOnPriorOccurrence();
  });
  it("ignores zero-duration and orphan resolved heartbeats when no open occurrence exists", async () => {
    await assertIgnoresZeroDurationResolvedWithoutOpenOccurrence();
  });
  it("closes an open occurrence on a zero-duration resolved heartbeat without later phantom rows", async () => {
    await assertResolvesOpenOccurrenceOnZeroDurationHeartbeat();
  });
});

function customWebhook(options: {
  fingerprint: string;
  status: "firing" | "resolved";
  labels: Record<string, string>;
  annotations?: Record<string, string>;
  startsAt?: string;
}) {
  const annotations = options.annotations ?? { summary: "Chore summary" };
  const base = webhook(
    options.fingerprint,
    options.status,
    options.startsAt ?? "2026-08-08T18:00:00Z",
  );
  return AlertmanagerWebhookSchema.parse({
    ...base,
    alerts: base.alerts.map((entry) => ({
      ...entry,
      labels: options.labels,
      annotations,
    })),
  });
}

describe("PostgreSQL reconciler hygiene, scoped reads, and Home Assistant outbox", () => {
  it("skips Watchdog, InfoInhibitor, info severity, and null-only receivers across webhook and snapshot", async () => {
    await pgFixture.repository.ingestWebhook(
      input(
        customWebhook({
          fingerprint: "fp-watchdog",
          status: "firing",
          labels: { alertname: "Watchdog", severity: "none" },
        }),
        "2026-08-08T18:00:01Z",
      ),
    );
    await pgFixture.repository.ingestWebhook(
      input(
        customWebhook({
          fingerprint: "fp-inhibitor",
          status: "firing",
          labels: { alertname: "InfoInhibitor", severity: "none" },
        }),
        "2026-08-08T18:00:02Z",
      ),
    );
    await pgFixture.repository.ingestWebhook(
      input(
        webhook("fp-info-webhook", "firing", "2026-08-08T18:00:00Z", "info"),
        "2026-08-08T18:00:03Z",
      ),
    );

    const reconcileResult = await pgFixture.repository.reconcileSnapshot({
      alerts: [
        AlertmanagerSnapshotAlertSchema.parse({
          annotations: { summary: "Watchdog" },
          endsAt: "0001-01-01T00:00:00Z",
          fingerprint: "fp-snap-watchdog",
          startsAt: "2026-08-08T18:00:00Z",
          labels: { alertname: "Watchdog", severity: "none" },
          status: { inhibitedBy: [], silencedBy: [], state: "active" },
        }),
        AlertmanagerSnapshotAlertSchema.parse({
          annotations: { summary: "Info" },
          endsAt: "0001-01-01T00:00:00Z",
          fingerprint: "fp-snap-info",
          startsAt: "2026-08-08T18:00:00Z",
          labels: { alertname: "InformationalOnly", severity: "info" },
          status: { inhibitedBy: [], silencedBy: [], state: "active" },
        }),
        AlertmanagerSnapshotAlertSchema.parse({
          annotations: { summary: "Null routed" },
          endsAt: "0001-01-01T00:00:00Z",
          fingerprint: "fp-snap-null",
          startsAt: "2026-08-08T18:00:00Z",
          labels: { alertname: "NullRoutedWarning", severity: "warning" },
          receivers: [{ name: "null" }],
          status: { inhibitedBy: [], silencedBy: [], state: "active" },
        }),
      ],
      startedAtNs: nanoseconds("2026-08-08T18:01:00Z"),
      completedAtNs: nanoseconds("2026-08-08T18:01:01Z"),
      missingGraceNs: 300_000_000_000n,
    });

    expect(reconcileResult).toEqual({ active: 0, opened: 0, resolved: 0 });
    const allAlerts = await pgFixture.repository.listAlerts({ limit: 10 });
    expect(allAlerts.items).toEqual([]);
  });
});

describe("PostgreSQL Home Assistant outbox and scoped reads", () => {
  it("queues HA notifications once for non-pet-care household alerts, queues dismiss on resolve, and scopes queries", async () => {
    const roborockLabels = {
      alertname: "RoborockConsumableDue",
      category: "household",
      severity: "warning",
      service: "roborock",
      vacuum: "Downstairs Roborock",
    };
    const roborockIngest = await pgFixture.repository.ingestWebhook(
      input(
        customWebhook({
          fingerprint: "fp-roborock",
          status: "firing",
          labels: roborockLabels,
          annotations: { summary: "Main brush needs replacement" },
        }),
        "2026-08-08T18:00:01Z",
        true,
      ),
    );
    expect(roborockIngest.emailQueued).toBe(false);
    await pgFixture.repository.ingestWebhook(
      input(
        customWebhook({
          fingerprint: "fp-roborock",
          status: "firing",
          labels: roborockLabels,
          annotations: { summary: "Main brush needs replacement" },
        }),
        "2026-08-09T06:00:01Z",
        true,
      ),
    );
    const petCareIngest = await pgFixture.repository.ingestWebhook(
      input(
        customWebhook({
          fingerprint: "fp-pet-care",
          status: "firing",
          labels: {
            alertname: "LitterRobotWasteDrawerNearlyFull",
            category: "household",
            severity: "critical",
            service: "pet-care",
          },
        }),
        "2026-08-08T18:00:02Z",
        true,
      ),
    );
    expect(petCareIngest.emailQueued).toBe(true);
    await pgFixture.repository.ingestWebhook(
      input(webhook("fp-ops-alert", "firing"), "2026-08-08T18:00:03Z", false),
    );

    const opsSummary = await pgFixture.repository.summary({ scope: "ops" });
    const houseSummary = await pgFixture.repository.summary({ scope: "house" });
    const allSummary = await pgFixture.repository.summary({ scope: "all" });
    expect(opsSummary).toMatchObject({ open: 1, critical: 0, warning: 1 });
    expect(houseSummary).toMatchObject({ open: 2, critical: 1, warning: 1 });
    expect(allSummary).toMatchObject({ open: 3, critical: 1, warning: 2 });

    const opsAlerts = await pgFixture.repository.listAlerts({
      limit: 10,
      scope: "ops",
    });
    const houseAlerts = await pgFixture.repository.listAlerts({
      limit: 10,
      scope: "house",
    });
    const houseEvents = await pgFixture.repository.listEvents({
      limit: 10,
      scope: "house",
    });
    expect(opsAlerts.items.map((item) => item.fingerprint)).toEqual([
      "fp-ops-alert",
    ]);
    expect(
      houseAlerts.items.map((item) => item.fingerprint).toSorted(),
    ).toEqual(["fp-pet-care", "fp-roborock"]);
    expect(
      houseEvents.items.map((item) => item.alert.fingerprint).toSorted(),
    ).toEqual(["fp-pet-care", "fp-roborock"]);

    const claimed =
      await pgFixture.repository.claimPendingHomeAssistantNotifications(
        nanoseconds("2026-08-09T06:01:00Z"),
        10,
        nanoseconds("2026-08-09T06:01:00Z"),
      );
    expect(claimed).toHaveLength(1);
    expect(claimed[0]?.notification).toEqual({
      action: "notify",
      notificationId: "hub-house-fp-roborock",
      title: "[House] RoborockConsumableDue",
      message: "Main brush needs replacement",
    });
    const firstClaim = claimed[0];
    if (firstClaim === undefined) throw new Error("expected HA claim");
    await pgFixture.repository.markHomeAssistantSent({
      id: firstClaim.id,
      sendClaimId: firstClaim.sendClaimId,
      sentAtNs: nanoseconds("2026-08-09T06:01:05Z"),
    });

    await pgFixture.repository.ingestWebhook(
      input(
        customWebhook({
          fingerprint: "fp-roborock",
          status: "resolved",
          labels: roborockLabels,
          annotations: { summary: "Main brush needs replacement" },
        }),
        "2026-08-09T06:10:01Z",
        false,
      ),
    );
    const dismissClaim =
      await pgFixture.repository.claimPendingHomeAssistantNotifications(
        nanoseconds("2026-08-09T06:11:00Z"),
        10,
        nanoseconds("2026-08-09T06:11:00Z"),
      );
    expect(dismissClaim).toHaveLength(1);
    expect(dismissClaim[0]?.notification).toEqual({
      action: "dismiss",
      notificationId: "hub-house-fp-roborock",
    });
  });

  it("cancels unsent HA notify and queues dismiss when snapshot reconciles resolution", async () => {
    const start = nanoseconds("2026-08-09T07:00:00Z");
    await reconcileSnapshotAbsence(
      AlertmanagerSnapshotAlertSchema.parse({
        annotations: { description: "Replace HEPA filter soon" },
        endsAt: "0001-01-01T00:00:00Z",
        fingerprint: "fp-snap-chore",
        startsAt: "2026-08-09T07:00:00Z",
        labels: {
          alertname: "AirPurifierFilterDue",
          category: "household",
          severity: "warning",
          service: "air-purifier",
        },
        status: { inhibitedBy: [], silencedBy: [], state: "active" },
      }),
      start,
    );

    const snapRows = await pgFixture.prisma.homeAssistantOutbox.findMany({
      where: { notificationId: "hub-house-fp-snap-chore" },
      orderBy: { createdAtNs: "asc" },
    });
    expect(snapRows).toHaveLength(2);
    expect(snapRows[0]).toMatchObject({
      action: "notify",
      message: "Replace HEPA filter soon",
      sentAtNs: null,
    });
    expect(snapRows[0]?.canceledAtNs).not.toBeNull();
    expect(snapRows[1]).toMatchObject({
      action: "dismiss",
      canceledAtNs: null,
    });
  });
});

describe("PostgreSQL Home Assistant outbox concurrent resolution ordering", () => {
  it("holds dismiss until an in-flight notify settles and cancels failed notify on a resolved occurrence", async () => {
    const labels = {
      alertname: "RoborockFilterDue",
      category: "household",
      severity: "warning",
      service: "roborock",
    };
    await pgFixture.repository.ingestWebhook(
      input(
        customWebhook({
          fingerprint: "fp-inflight-chore",
          status: "firing",
          labels,
          annotations: { summary: "Filter replacement due" },
        }),
        "2026-08-09T08:00:01Z",
        false,
      ),
    );

    const notifyClaims =
      await pgFixture.repository.claimPendingHomeAssistantNotifications(
        nanoseconds("2026-08-09T08:00:05Z"),
        10,
        nanoseconds("2026-08-09T08:00:05Z"),
      );
    expect(notifyClaims).toHaveLength(1);
    const notifyClaim = notifyClaims[0];
    if (notifyClaim === undefined) throw new Error("expected notify claim");

    // Occurrence resolves while notifyClaim is still in-flight
    await pgFixture.repository.ingestWebhook(
      input(
        customWebhook({
          fingerprint: "fp-inflight-chore",
          status: "resolved",
          labels,
          annotations: { summary: "Filter replacement due" },
        }),
        "2026-08-09T08:00:10Z",
        false,
      ),
    );

    // Dismiss must NOT race ahead while notify is still claimed
    const duringInflight =
      await pgFixture.repository.claimPendingHomeAssistantNotifications(
        nanoseconds("2026-08-09T08:00:12Z"),
        10,
        nanoseconds("2026-08-09T08:00:12Z"),
      );
    expect(duringInflight).toEqual([]);

    // In-flight notify fails -> canceled because occurrence is already resolved
    await pgFixture.repository.markHomeAssistantFailed({
      id: notifyClaim.id,
      sendClaimId: notifyClaim.sendClaimId,
      failedAtNs: nanoseconds("2026-08-09T08:00:15Z"),
      nextAttemptAtNs: nanoseconds("2026-08-09T08:00:45Z"),
      error: "timeout",
    });

    // Even past nextAttemptAtNs, notify is never retried and dismiss now claims cleanly
    const afterFailure =
      await pgFixture.repository.claimPendingHomeAssistantNotifications(
        nanoseconds("2026-08-09T08:01:00Z"),
        10,
        nanoseconds("2026-08-09T08:01:00Z"),
      );
    expect(afterFailure).toHaveLength(1);
    expect(afterFailure[0]?.notification).toEqual({
      action: "dismiss",
      notificationId: "hub-house-fp-inflight-chore",
    });
  });
});

describe("PostgreSQL ops facets, cache, and change retention", () => {
  beforeEach(async () => {
    await pgFixture.prisma.opsFacet.deleteMany();
  });

  it("persists facets, serves from in-memory cache, hydrates cold starts, and prunes expired changes", async () => {
    const writer = new PrismaOpsRepository(pgFixture.prisma);
    expect(await writer.latestSnapshotReceivedAtNs()).toBeNull();
    expect(await writer.getFacet("renovate")).toBeNull();
    expect(await writer.getAllFacets()).toEqual({
      facets: {},
      receivedAtNs: null,
      generatedAtNs: null,
    });

    const ingestAt = "2026-09-24T12:00:00Z";
    const generatedAtNs = nanoseconds(ingestAt);
    const receivedAtNs = nanoseconds("2026-09-24T12:00:05Z");
    const fixture = fixtureOpsIngest(ingestAt);

    await writer.storeSnapshot({
      snapshot: fixture.snapshot,
      generatedAtNs,
      receivedAtNs,
      changes: [
        ...fixture.changes.map((change) => ({
          ...change,
          occurredAtNs: nanoseconds(change.occurredAt),
        })),
        {
          source: "github",
          externalId: "pr:expired-change",
          kind: "merge",
          title: "Expired merge outside retention window",
          occurredAt: "2026-01-01T00:00:00Z",
          occurredAtNs: nanoseconds("2026-01-01T00:00:00Z"),
          severity: "info",
        },
      ],
      facets: FIXTURE_OPS_FACETS,
      retentionDays: 90,
    });

    expect(await writer.latestSnapshotReceivedAtNs()).toBe(receivedAtNs);
    const retainedChanges = await writer.listChanges({ limit: 100 });
    expect(retainedChanges.map((change) => change.externalId)).not.toContain(
      "pr:expired-change",
    );
    expect(retainedChanges).toHaveLength(3);

    const warmAll = await writer.getAllFacets();
    expect(warmAll.generatedAtNs).toBe(generatedAtNs);
    expect(warmAll.receivedAtNs).toBe(receivedAtNs);
    expect(Object.keys(warmAll.facets).toSorted()).toEqual(
      [...FACET_KEYS].toSorted(),
    );

    // Cold-start repository hydrates directly from PostgreSQL and validates schemas.
    const coldReader = new PrismaOpsRepository(pgFixture.prisma);
    const coldRenovate = await coldReader.getFacet("renovate");
    expect(coldRenovate?.generatedAtNs).toBe(generatedAtNs);
    expect(coldRenovate?.data.openPrCount).toBe(3);

    const coldAll = await coldReader.getAllFacets();
    expect(Object.keys(coldAll.facets).toSorted()).toEqual(
      [...FACET_KEYS].toSorted(),
    );
    const analyticsSiteCount = await readAnalyticsSiteCount();
    expect(analyticsSiteCount).toBeGreaterThan(0);
    expect(coldAll.facets.analytics?.sites).toHaveLength(analyticsSiteCount);
  });
});
