import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { Delivery } from "#infrastructure/delivery.ts";
import { createApp } from "#server/app.ts";
import { StageSchema, deliveryWorkflowId } from "#shared/contract.ts";
import { createTestDatabase } from "#testing/postgres.ts";
import { seedDelivery, testOperator } from "#testing/seed.ts";
import {
  ADMIN_PRINCIPAL,
  TRPC_TEST_TOKENS,
  bearerHeaders,
  createFullTestTrpcApp,
  createTestTrpcClient,
  expectTrpcRefusal,
  humanIngressHeaders,
  type TestTrpcApp,
} from "./trpc-test-harness.ts";

let cluster: Awaited<ReturnType<typeof createTestDatabase>>;
let delivery: Delivery;
let fixture: Awaited<ReturnType<typeof seedDelivery>>;
let writes = true;
let app: TestTrpcApp;

beforeAll(async () => {
  cluster = await createTestDatabase();
  delivery = new Delivery(cluster.database, 1);
  fixture = await seedDelivery(delivery);
  app = createFullTestTrpcApp(delivery, () => Promise.resolve(writes));
}, 60_000);

afterAll(async () => {
  await cluster.close();
});

async function envGeneration(id: string) {
  const row = await delivery.database.environment.findUniqueOrThrow({
    where: { id },
  });
  return row.generation;
}

describe("Delivery-A2a auth, registrations and artifacts over tRPC", () => {
  test("auth, scope, human-vs-machine and forum publish-only rules match REST", async () => {
    const badBearer = createTestTrpcClient(
      app,
      bearerHeaders("invalid-credential-token"),
    );
    const anonProxy = createTestTrpcClient(app, {});
    const readonly = createTestTrpcClient(
      app,
      bearerHeaders(TRPC_TEST_TOKENS.readonly),
    );
    const human = createTestTrpcClient(app, humanIngressHeaders);
    const publishOnly = createTestTrpcClient(
      app,
      bearerHeaders(TRPC_TEST_TOKENS.publishOnly),
    );

    expect(
      await expectTrpcRefusal(badBearer.catalog.state.query()),
    ).toMatchObject({ status: 401, code: "UNAUTHORIZED" });
    expect(
      await expectTrpcRefusal(anonProxy.catalog.state.query()),
    ).toMatchObject({ status: 403, code: "FORBIDDEN" });
    expect(
      await expectTrpcRefusal(readonly.dispatch.pending.query()),
    ).toMatchObject({ status: 403, code: "FORBIDDEN" });
    expect(
      await expectTrpcRefusal(readonly.ownership.handoverContext.query()),
    ).toMatchObject({ status: 403, code: "FORBIDDEN" });
    expect(
      await expectTrpcRefusal(
        readonly.registrations.pipeline.mutate({
          id: "denied/1",
          definition: {
            kind: "argocd",
            application: "denied",
            chartRepository: "https://chartmuseum.tailnet-1a49.ts.net",
            chartName: "denied",
            chartComponent: "chart",
            parameters: {},
            artifactParameters: {},
            namespace: "denied",
          },
        }),
      ),
    ).toMatchObject({ status: 403, code: "FORBIDDEN" });

    // Human operator cannot invoke machine-only procedures
    expect(
      await expectTrpcRefusal(human.qualification.reconcileReferences.mutate()),
    ).toMatchObject({ status: 403, code: "FORBIDDEN" });
    expect(
      await expectTrpcRefusal(human.imageRefresh.activeIntent.query()),
    ).toMatchObject({ status: 403, code: "FORBIDDEN" });

    // Publish-only credential lacks `read` for ordinary reads, but is admitted
    // to `forum.qualifiedBundle` (returns NOT_FOUND rather than FORBIDDEN).
    expect(await expectTrpcRefusal(publishOnly.overview.query())).toMatchObject(
      { status: 403, code: "FORBIDDEN" },
    );
    expect(
      await expectTrpcRefusal(
        publishOnly.forum.qualifiedBundle.query({
          xenforoVersion: "2.3.7",
          manifestDigest: `sha256:${"0".repeat(64)}`,
        }),
      ),
    ).toMatchObject({ status: 404, code: "NOT_FOUND" });
  });

  test("registrations, build publication, qualification, artifacts and version composition", async () => {
    const admin = createTestTrpcClient(
      app,
      bearerHeaders(TRPC_TEST_TOKENS.admin),
    );
    const publisher = createTestTrpcClient(
      app,
      bearerHeaders(TRPC_TEST_TOKENS.publisher),
    );
    const executor = createTestTrpcClient(
      app,
      bearerHeaders(TRPC_TEST_TOKENS.executor),
    );

    const search = await admin.hub.search.query({ q: "arcade", limit: 5 });
    expect(search.items.length).toBeGreaterThan(0);

    expect(await admin.catalog.state.query()).toEqual({
      catalogRevision: null,
      reconciledAt: null,
    });
    expect(
      await expectTrpcRefusal(admin.ownership.handoverContext.query()),
    ).toMatchObject({ status: 503, code: "PAUSED" });

    const pipe = await admin.registrations.pipeline.mutate({
      id: "golink/1",
      definition: {
        kind: "argocd",
        application: "golink",
        chartRepository: "https://chartmuseum.tailnet-1a49.ts.net",
        chartName: "golink",
        chartComponent: "chart",
        parameters: {},
        artifactParameters: { "image.ref": "server" },
        namespace: "golink",
      },
    });
    expect(pipe.id).toBe("golink/1");

    const env = await admin.registrations.environment.mutate({
      id: "golink/prod",
      serviceId: "golink",
      name: "prod",
      application: "golink",
      pipelineRevisionId: "golink/1",
      configurationRevision: "cfg/1",
      configuration: {},
      automatic: false,
    });
    expect(env.id).toBe("golink/prod");

    const imgDigest = `sha256:${"c".repeat(64)}`;
    const chartDigest = `sha256:${"d".repeat(64)}`;
    const published = await publisher.builds.publish.mutate({
      requestId: "trpc-build-1",
      serviceId: "golink",
      sourceRevision: "b".repeat(40),
      ciUrl: "https://woodpecker.sjer.red/repos/1/pipeline/10",
      verifiedAt: new Date().toISOString(),
      artifacts: [
        {
          id: "golink-img-10",
          component: "server",
          kind: "image",
          uri: "docker.io/shepherdjerred/golink",
          digest: imgDigest,
          version: "2.0.0",
        },
        {
          id: "golink-chart-10",
          component: "chart",
          kind: "chart",
          uri: "https://chartmuseum.tailnet-1a49.ts.net/charts/golink-2.0.0.tgz",
          digest: chartDigest,
          version: "2.0.0",
        },
      ],
    });
    expect(published.artifacts).toEqual(["golink-img-10", "golink-chart-10"]);

    const pendingQual = await executor.qualification.pending.query();
    expect(pendingQual.builds.some((b) => b.id === published.buildId)).toBe(
      true,
    );

    const qualified = await executor.qualification.qualifyBuild.mutate({
      id: published.buildId,
    });
    expect(qualified.status).toBe("verified");
    expect(await executor.qualification.reconcileReferences.mutate()).toEqual({
      processed: 0,
      waiting: 0,
    });

    const latest = await publisher.artifacts.latestQualified.query({
      serviceId: "golink",
      component: "server",
      kind: "image",
    });
    expect(latest.digest).toBe(imgDigest);

    const retainable = await publisher.artifacts.latestRetainable.query({
      serviceId: "golink",
      component: "server",
      kind: "image",
      beforePipeline: 99,
    });
    expect(retainable.digest).toBe(imgDigest);

    const exact = await publisher.artifacts.findQualified.query({
      serviceId: "golink",
      component: "server",
      kind: "image",
      digest: imgDigest,
    });
    expect(exact.id).toBe("golink-img-10");

    const composed = await publisher.versions.compose.mutate({
      requestId: "trpc-compose-1",
      serviceId: "golink",
      components: {
        server: "golink-img-10",
        chart: "golink-chart-10",
      },
    });
    expect(composed.serviceId).toBe("golink");
  });
});

describe("Delivery-A2a execution, write-pause and metrics over tRPC", () => {
  test("end-to-end deployment dispatch, claim, lease, stage, finish and monitor reads", async () => {
    const deployer = createTestTrpcClient(
      app,
      bearerHeaders(TRPC_TEST_TOKENS.deployer),
    );
    const executor = createTestTrpcClient(
      app,
      bearerHeaders(TRPC_TEST_TOKENS.executor),
    );

    const created = await deployer.deployment.request.mutate({
      requestId: "trpc-exec-1",
      environmentId: fixture.environment.id,
      versionSetRevisionId: fixture.versionSet.id,
      expectedGeneration: await envGeneration(fixture.environment.id),
      kind: "deploy",
    });
    const owner = {
      workflowId: deliveryWorkflowId(created.id),
      workflowRunId: "run-trpc-1",
    };

    const pending = await executor.dispatch.pending.query();
    expect(pending.deployments.some((d) => d.id === created.id)).toBe(true);

    expect(
      await executor.dispatch.submitted.mutate({
        id: created.id,
        body: { workflowId: owner.workflowId },
      }),
    ).toBeDefined();

    const monitor = await executor.dispatch.monitor.query();
    expect(monitor.deployments).toEqual(expect.any(Array));

    const claimed = await executor.deployment.claim.mutate({
      id: created.id,
      body: { executor: owner },
    });
    expect(claimed.deployment.status).toBe("running");

    const lease = await executor.deployment.renewLease.mutate({
      id: created.id,
      body: owner,
    });
    expect(lease.leaseExpiresAt).toEqual(expect.any(String));

    const stageRunning = StageSchema.parse(
      await executor.deployment.stage.mutate({
        id: created.id,
        body: {
          key: "reconcile",
          status: "running",
          operationId: "trpc-op-1",
          message: "Syncing",
          executor: owner,
        },
      }),
    );
    expect(stageRunning.status).toBe("running");

    const stageDone = StageSchema.parse(
      await executor.deployment.stage.mutate({
        id: created.id,
        body: {
          key: "reconcile",
          status: "succeeded",
          operationId: "trpc-op-1",
          message: "Synced",
          executor: owner,
        },
      }),
    );
    expect(stageDone.status).toBe("succeeded");

    const finished = await executor.deployment.finish.mutate({
      id: created.id,
      body: {
        status: "succeeded",
        message: "Accepted via tRPC",
        observedRevisionId: fixture.versionSet.id,
        evidence: [
          { kind: "reconciliation", summary: "ArgoCD synced" },
          { kind: "acceptance", summary: "Runtime healthy" },
        ],
        executor: owner,
      },
    });
    expect(finished.status).toBe("succeeded");

    expect(await executor.monitors.watching.query()).toEqual(expect.any(Array));
    const drift = await executor.drift.selfHealing.query();
    expect(drift.applications).toEqual(expect.any(Array));
    const removals = await executor.removals.list.query();
    expect(removals.removals).toEqual(expect.any(Array));
    expect(await executor.dispatch.reconcile.mutate()).toHaveProperty(
      "deployments",
    );
  });
});

describe("Delivery-A2a write-pause and metrics over tRPC", () => {
  test("write pause enforces PAUSED on non-exempt writes and allows existing stage settlement", async () => {
    const deployer = createTestTrpcClient(
      app,
      bearerHeaders(TRPC_TEST_TOKENS.deployer),
    );
    const executor = createTestTrpcClient(
      app,
      bearerHeaders(TRPC_TEST_TOKENS.executor),
    );
    const admin = createTestTrpcClient(
      app,
      bearerHeaders(TRPC_TEST_TOKENS.admin),
    );

    const dep = await deployer.deployment.request.mutate({
      requestId: "trpc-pause-1",
      environmentId: fixture.environment.id,
      versionSetRevisionId: fixture.versionSet.id,
      expectedGeneration: await envGeneration(fixture.environment.id),
      kind: "deploy",
    });
    const owner = {
      workflowId: deliveryWorkflowId(dep.id),
      workflowRunId: "run-pause-1",
    };
    await executor.deployment.claim.mutate({
      id: dep.id,
      body: { executor: owner },
    });
    await executor.deployment.stage.mutate({
      id: dep.id,
      body: {
        key: "reconcile",
        status: "running",
        operationId: "pause-op-1",
        message: "Started before pause",
        executor: owner,
      },
    });

    writes = false;
    try {
      expect(
        await expectTrpcRefusal(executor.dispatch.reconcile.mutate()),
      ).toMatchObject({ status: 503, code: "PAUSED" });
      expect(
        await expectTrpcRefusal(
          executor.deployment.stage.mutate({
            id: dep.id,
            body: {
              key: "verify",
              status: "running",
              operationId: "pause-op-2",
              message: "New stage refused",
              executor: owner,
            },
          }),
        ),
      ).toMatchObject({ status: 503, code: "PAUSED" });

      // Settling an already-running stage checkpoint succeeds while paused
      const settledStage = StageSchema.parse(
        await executor.deployment.stage.mutate({
          id: dep.id,
          body: {
            key: "reconcile",
            status: "succeeded",
            operationId: "pause-op-1",
            message: "Settled during pause",
            executor: owner,
          },
        }),
      );
      expect(settledStage.status).toBe("succeeded");

      // Exempt writes (finish, recoveryIntent.create/list) succeed while paused
      const failed = await executor.deployment.finish.mutate({
        id: dep.id,
        body: {
          status: "failed",
          message: "Needs independent inspection",
          recoveryRequired: true,
          executor: owner,
        },
      });
      expect(failed.recoveryRequired).toBe(true);

      const intent = await admin.recoveryIntent.create.mutate({
        deploymentId: dep.id,
        body: {
          requestId: "trpc-recovery-intent-1",
          reason: "Inspecting paused deployment via tRPC",
          expectedGeneration: await envGeneration(fixture.environment.id),
        },
      });
      expect(intent.deploymentId).toBe(dep.id);

      // Duplicate intent with different requestId returns CONFLICT (409)
      expect(
        await expectTrpcRefusal(
          admin.recoveryIntent.create.mutate({
            deploymentId: dep.id,
            body: {
              requestId: "trpc-recovery-intent-conflict",
              reason: "Conflicting second intent via tRPC",
              expectedGeneration: await envGeneration(fixture.environment.id),
            },
          }),
        ),
      ).toMatchObject({ status: 409, code: "CONFLICT" });

      const listed = await admin.recoveryIntent.list.query({
        status: "pending",
      });
      expect(listed.intents.some((item) => item.id === intent.id)).toBe(true);
      expect(
        await expectTrpcRefusal(
          admin.recoveryIntent.list.query({ status: "all" }),
        ),
      ).toMatchObject({ status: 400, code: "INVALID" });
    } finally {
      writes = true;
    }
  });

  test("metrics record bounded delivery_trpc_procedures_total with zero /api/v1 hits on tRPC-only traffic", async () => {
    const freshApp = createApp({
      delivery,
      ciOrigin: "https://woodpecker.sjer.red",
      ciRepositoryId: 1,
      qualifyBuild: () => Promise.resolve("verified" as const),
      peerAddress: () => "127.0.0.1",
      config: {
        publicOrigin: "http://delivery.test",
        operatorLogins: () => Promise.resolve([testOperator.id]),
        trustedProxyAddresses: () => Promise.resolve(["127.0.0.1"]),
        writesEnabled: () => Promise.resolve(true),
        enabledEnvironments: () => Promise.resolve([]),
        machineCredentials: [
          { token: TRPC_TEST_TOKENS.admin, principal: ADMIN_PRINCIPAL },
        ],
      },
    });
    const admin = createTestTrpcClient(
      freshApp,
      bearerHeaders(TRPC_TEST_TOKENS.admin),
    );
    await admin.catalog.state.query();
    await expectTrpcRefusal(
      admin.platform.plan.query({ id: "does-not-exist" }),
    );

    const metricsRes = await freshApp.request("/metrics");
    const text = await metricsRes.text();
    expect(text).toContain("# TYPE delivery_trpc_procedures_total counter");
    expect(text).toContain(
      'delivery_trpc_procedures_total{procedure="catalog.state",type="query",result="ok"} 1',
    );
    expect(text).toContain(
      'delivery_trpc_procedures_total{procedure="platform.plan",type="query",result="error"} 1',
    );
    expect(text).toContain(
      'delivery_http_requests_total{method="GET",route="/trpc/catalog.state",status="200"} 1',
    );
    expect(text).not.toContain('route="/api/v1/');
    expect(text).not.toContain("does-not-exist");
  });
});
