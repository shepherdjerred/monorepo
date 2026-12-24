import { describe, expect, test } from "vitest";
import { createDatabase } from "#infrastructure/database.ts";
import { Delivery } from "#infrastructure/delivery.ts";
import { createApp } from "#server/app.ts";
import { createBrowserRouter } from "#server/browser/router.ts";
import { createServerHandlers } from "#server/handlers/server-handlers.ts";
import { createTrpcProcedureCounts } from "#server/request-counts.ts";

/**
 * Every `/api/v1/*` REST route mapped to its exact tRPC procedure twin.
 * Keeps Delivery-A2a's serve-both surface complete: adding a new REST route
 * without a tRPC twin (or removing a procedure) fails this test immediately.
 */
const REST_TO_TRPC: Readonly<Record<string, string>> = {
  "GET /api/v1/identity": "identity",
  "GET /api/v1/overview": "overview",
  "GET /api/v1/hub": "hub.overview",
  "GET /api/v1/hub/grid": "hub.grid",
  "GET /api/v1/search": "hub.search",
  "GET /api/v1/commits": "commits.list",
  "GET /api/v1/commits/:sha": "commits.detail",
  "GET /api/v1/services/:id/pipeline": "service.pipeline",
  "GET /api/v1/services/:id/executions": "service.executions",
  "POST /api/v1/services/:id/retire": "service.retire",
  "GET /api/v1/builds/:id": "trace.build",
  "GET /api/v1/versions/:id/trace": "trace.version",
  "GET /api/v1/builds/:id/ci": "integration.ci",
  "GET /api/v1/builds/:id/source": "integration.source",
  "GET /api/v1/environments/:id/runtime": "integration.runtime",
  "GET /api/v1/deployments/:id": "deployment.detail",
  "POST /api/v1/deployments": "deployment.request",
  "POST /api/v1/deployments/:id/approval": "deployment.approve",
  "POST /api/v1/deployments/:id/plan-approval": "deployment.approvePlan",
  "POST /api/v1/deployments/:id/cancel": "deployment.cancel",
  "POST /api/v1/deployments/:id/retry": "deployment.retry",
  "POST /api/v1/deployments/:id/claim": "deployment.claim",
  "POST /api/v1/deployments/:id/handoff": "deployment.handoff",
  "POST /api/v1/deployments/:id/successor": "deployment.successor",
  "POST /api/v1/deployments/:id/attestations": "deployment.attest",
  "POST /api/v1/deployments/:id/lease": "deployment.renewLease",
  "POST /api/v1/deployments/:id/orphan": "deployment.orphan",
  "POST /api/v1/deployments/:id/stages": "deployment.stage",
  "POST /api/v1/deployments/:id/finish": "deployment.finish",
  "POST /api/v1/deployments/:id/monitor/observations":
    "deployment.observeMonitor",
  "POST /api/v1/deployments/:id/drift": "deployment.recordDrift",
  "GET /api/v1/deployments": "deployments.list",
  "GET /api/v1/approvals": "approvals.list",
  "GET /api/v1/activity": "activity.list",
  "GET /api/v1/builds": "builds.list",
  "POST /api/v1/builds": "builds.publish",
  "GET /api/v1/environments/:id": "environment.detail",
  "GET /api/v1/environments/:id/selection": "environment.selection",
  "GET /api/v1/environments/:id/monitor": "environment.monitor",
  "GET /api/v1/environments/:id/rollback-candidates":
    "environment.rollbackCandidates",
  "POST /api/v1/environments/:id/removed": "environment.recordRemoved",
  "POST /api/v1/environments/:id/control-plane":
    "environment.requestControlPlaneUpgrade",
  "GET /api/v1/environments/:id/workers": "workers.list",
  "POST /api/v1/workers": "workers.register",
  "GET /api/v1/workers/retirement-candidates": "workers.retirementCandidates",
  "POST /api/v1/workers/auto-retire-batch": "workers.autoRetireBatch",
  "POST /api/v1/workers/:id/auto-retire": "workers.autoRetire",
  "POST /api/v1/workers/:id/retire": "workers.retire",
  "GET /api/v1/recovery-intents/:id": "recoveryIntent.detail",
  "GET /api/v1/recovery-intents": "recoveryIntent.list",
  "POST /api/v1/deployments/:id/recovery-intents": "recoveryIntent.create",
  "POST /api/v1/recovery-intents/:id/settle": "recoveryIntent.settle",
  "POST /api/v1/recovery-intents/:id/abandon": "recoveryIntent.abandon",
  "GET /api/v1/versions": "versions.list",
  "GET /api/v1/versions/:id": "versions.detail",
  "POST /api/v1/versions": "versions.compose",
  "POST /api/v1/platform/deployments": "platform.request",
  "POST /api/v1/platform/plans": "platform.recordPlan",
  "GET /api/v1/platform/plans/:id": "platform.plan",
  "POST /api/v1/platform-recovery/:id/approve": "platformRecovery.decide",
  "POST /api/v1/deployments/:id/platform-recovery": "platformRecovery.request",
  "GET /api/v1/platform-recovery/pending": "platformRecovery.pending",
  "GET /api/v1/platform-recovery/:id": "platformRecovery.detail",
  "POST /api/v1/platform-recovery/:id/submitted": "platformRecovery.submitted",
  "POST /api/v1/platform-recovery/:id/complete": "platformRecovery.complete",
  "POST /api/v1/platform-recovery/:id/fail": "platformRecovery.fail",
  "POST /api/v1/platform-recovery/:id/native": "platformRecovery.recordNative",
  "POST /api/v1/platform-recovery/:id/plan": "platformRecovery.recordPlan",
  "GET /api/v1/platform-recovery/:id/plan": "platformRecovery.plan",
  "POST /api/v1/platform-recovery/:id/admit-apply":
    "platformRecovery.admitApply",
  "POST /api/v1/deployments/:id/worker-recovery": "workerRecovery.request",
  "GET /api/v1/worker-recovery/pending": "workerRecovery.pending",
  "GET /api/v1/worker-recovery/:id/observation": "workerRecovery.observation",
  "GET /api/v1/worker-recovery/:id": "workerRecovery.detail",
  "POST /api/v1/worker-recovery/:id/submitted": "workerRecovery.submitted",
  "POST /api/v1/worker-recovery/:id/complete": "workerRecovery.complete",
  "POST /api/v1/worker-recovery/:id/fail": "workerRecovery.fail",
  "POST /api/v1/deployments/:id/content-recovery": "contentRecovery.request",
  "GET /api/v1/content-recovery/:id": "contentRecovery.detail",
  "POST /api/v1/content-recovery/:id/native": "contentRecovery.recordNative",
  "POST /api/v1/content-recovery/:id/barrier": "contentRecovery.recordBarrier",
  "POST /api/v1/content-recovery/:id/admit-repair":
    "contentRecovery.admitRepair",
  "POST /api/v1/content-recovery/:id/complete": "contentRecovery.complete",
  "POST /api/v1/content-recovery/:id/fail": "contentRecovery.fail",
  "POST /api/v1/content-recovery/:id/admit-restore":
    "contentRecovery.admitRestore",
  "POST /api/v1/content-recovery/:id/restored": "contentRecovery.restored",
  "GET /api/v1/artifacts/latest-qualified": "artifacts.latestQualified",
  "GET /api/v1/artifacts/latest-retainable": "artifacts.latestRetainable",
  "GET /api/v1/artifacts/qualified-exact": "artifacts.findQualified",
  "POST /api/v1/artifacts/retention": "artifacts.evaluateRetention",
  "POST /api/v1/artifacts/upstream": "artifacts.acquireUpstream",
  "POST /api/v1/pipelines": "registrations.pipeline",
  "POST /api/v1/environments": "registrations.environment",
  "POST /api/v1/catalog/reconcile": "catalog.reconcile",
  "POST /api/v1/catalog/reconcile-main": "catalog.reconcileMain",
  "GET /api/v1/catalog": "catalog.state",
  "GET /api/v1/dispatch/pending": "dispatch.pending",
  "GET /api/v1/dispatch/monitor": "dispatch.monitor",
  "POST /api/v1/reconcile": "dispatch.reconcile",
  "POST /api/v1/dispatch/:id/submitted": "dispatch.submitted",
  "GET /api/v1/monitors/watching": "monitors.watching",
  "GET /api/v1/drift/self-healing": "drift.selfHealing",
  "GET /api/v1/removals": "removals.list",
  "POST /api/v1/qualification/reconcile-references":
    "qualification.reconcileReferences",
  "GET /api/v1/qualification/pending": "qualification.pending",
  "POST /api/v1/builds/:id/qualify": "qualification.qualifyBuild",
  "GET /api/v1/ownership-handover-context": "ownership.handoverContext",
  "GET /api/v1/forum/bundles/qualified": "forum.qualifiedBundle",
  "POST /api/v1/deployments/:id/forum-baseline-check":
    "forum.verifyDeploymentBaseline",
  "POST /api/v1/forum/bundles": "forum.publishBundle",
  "GET /api/v1/forum/bundles/pending": "forum.pendingBundles",
  "POST /api/v1/forum/bundles/:id/qualify": "forum.qualifyBundle",
  "POST /api/v1/forum/baselines": "forum.requestBaseline",
  "GET /api/v1/forum/baselines/pending": "forum.pendingBaselines",
  "GET /api/v1/forum/baselines/:id": "forum.baseline",
  "POST /api/v1/forum/baselines/:id/submitted": "forum.submittedBaseline",
  "POST /api/v1/forum/baselines/:id/complete": "forum.completeBaseline",
  "POST /api/v1/forum/baselines/:id/fail": "forum.failBaseline",
  "GET /api/v1/image-refresh/readiness": "imageRefresh.readiness",
  "GET /api/v1/image-refresh/services": "imageRefresh.services",
  "POST /api/v1/image-refresh/intents": "imageRefresh.createIntent",
  "GET /api/v1/image-refresh/intents/active": "imageRefresh.activeIntent",
  "GET /api/v1/image-refresh/intents/:id": "imageRefresh.intent",
  "POST /api/v1/image-refresh/intents/:id/bind-job": "imageRefresh.bindJob",
  "POST /api/v1/image-refresh/intents/:id/cancel": "imageRefresh.cancelIntent",
  "POST /api/v1/image-refresh/intents/:id/settle": "imageRefresh.settleIntent",
  "POST /api/v1/image-refresh/intents/:id/recover-terminal":
    "imageRefresh.recoverTerminalIntent",
  "GET /api/v1/events": "events.changes",
};

describe("Delivery tRPC router coverage", () => {
  test("every /api/v1 REST route has an exact tRPC procedure twin on AppRouter", () => {
    const delivery = new Delivery(
      createDatabase("postgres://unused:unused@127.0.0.1:1/unused"),
      1,
    );
    const options = {
      delivery,
      ciOrigin: "https://woodpecker.sjer.red",
      ciRepositoryId: 1,
      qualifyBuild: () => Promise.resolve("verified" as const),
      peerAddress: () => "127.0.0.1",
      enrichment: {
        ci: () => Promise.reject(new Error("unused")),
        source: () => Promise.reject(new Error("unused")),
        runtime: () => Promise.reject(new Error("unused")),
      },
      config: {
        publicOrigin: "http://delivery.test",
        machineCredentials: [],
        writesEnabled: () => Promise.resolve(true),
        operatorLogins: () => Promise.resolve([]),
        trustedProxyAddresses: () => Promise.resolve([]),
      },
    };
    const app = createApp(options);
    const restRoutes = [
      ...new Set(
        app.routes
          .filter(
            (route) =>
              route.path.startsWith("/api/v1/") &&
              (route.method === "GET" || route.method === "POST"),
          )
          .map((route) => `${route.method} ${route.path}`),
      ),
    ].toSorted();
    const recorded: string[] = [];
    const handlers = createServerHandlers(options, (outcome) => {
      recorded.push(outcome);
    });
    const router = createBrowserRouter(handlers);
    const trpcProcedures = Object.keys(router._def.procedures).toSorted();

    expect(restRoutes).toEqual(Object.keys(REST_TO_TRPC).toSorted());
    expect(trpcProcedures).toEqual(Object.values(REST_TO_TRPC).toSorted());
    expect(trpcProcedures.length).toBe(128);
    expect(recorded).toEqual([]);
  });

  test("createTrpcProcedureCounts aggregates bounded procedure/type/result series", () => {
    const counts = createTrpcProcedureCounts();
    counts.record("dispatch.pending", "query", "ok");
    counts.record("dispatch.pending", "query", "ok");
    counts.record("builds.publish", "mutation", "error");
    expect(counts.snapshot()).toEqual([
      { procedure: "dispatch.pending", type: "query", result: "ok", value: 2 },
      {
        procedure: "builds.publish",
        type: "mutation",
        result: "error",
        value: 1,
      },
    ]);
  });
});
