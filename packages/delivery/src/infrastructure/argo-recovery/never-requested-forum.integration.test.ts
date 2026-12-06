import { expect, test } from "vitest";
import { useDeliveryFixture } from "#testing/delivery-fixture.ts";
import {
  contentRecoveryCatalog,
  failedHeldDeployment,
} from "#testing/content-recovery-fixture.ts";
import { registration } from "#testing/catalog-fixture.ts";
import { testOperator } from "#testing/seed.ts";
import { createRecoveryInspector } from "#infrastructure/recovery.ts";
import { deliveryOperationId } from "#shared/operation-id.ts";

const scope = useDeliveryFixture({ catalog: contentRecoveryCatalog });
const priorOperationId = "6b1c507d-fa26-4e72-9918-cd66d7f664db";
const reason =
  "A Forum sync guard refused before any Argo operation was submitted";

/** A failed Forum release whose sync guard refused after recording the sync stage. */
async function refusedForumRelease(
  stages: readonly (readonly [string, string])[] = [
    ["step-apply-safety", "succeeded"],
    ["step-sync", "running"],
  ],
) {
  const db = scope.cluster.database;
  const id = `forum-refused-${crypto.randomUUID()}`;
  const env = await failedHeldDeployment(
    db,
    scope.fixture,
    id,
    await registration("specialized/storm-forum/pipeline.json"),
  );
  const operationId = deliveryOperationId(id);
  for (const [key, status] of stages)
    await db.stage.create({
      data: {
        id: `${id}/${key}`,
        deploymentId: id,
        key,
        status,
        operationId,
        message: `${key}: ${status}`,
        startedAt: new Date(),
      },
    });
  return { id, generation: env.generation };
}

/** The Forum Application, its last operation an earlier release's. */
function forumApplication(
  requestId: string,
  environmentId: string,
  options?: {
    phase?: "Succeeded" | "Failed";
    resources?: Record<string, unknown>[];
    syncResultResources?: Record<string, unknown>[];
  },
) {
  const source = {
    chart: "storm-forum",
    repoURL: "https://chartmuseum.tailnet-1a49.ts.net",
    targetRevision: "2.0.0-1",
  };
  return {
    metadata: {
      name: "storm-forum",
      resourceVersion: "1",
      annotations: { "delivery.shepherdjerred.com/environment": environmentId },
    },
    spec: { source },
    operation: null,
    status: {
      history: [{ id: 3, source }],
      operationState: {
        phase: options?.phase ?? ("Succeeded" as const),
        finishedAt: "2026-11-19T05:23:17Z",
        operation: {
          info: [
            { name: "ci.sjer.red/request-id", value: requestId },
            { name: "ci.sjer.red/operation-id", value: priorOperationId },
          ],
        },
        ...(options?.syncResultResources === undefined
          ? {}
          : { syncResult: { resources: options.syncResultResources } }),
      },
      resources: options?.resources ?? [],
    },
  };
}

test("an operator's Forum Application readback opens an intent only once the readback already proves it (AI-884)", async () => {
  const { id, generation } = await refusedForumRelease();
  const detail = await scope.delivery.detail(id);
  const request = {
    requestId: `${id}/argo`,
    reason,
    expectedGeneration: generation,
    expectedKind: "argo" as const,
  };
  const intents = async () =>
    await scope.cluster.database.recoveryIntent.count({
      where: { deploymentId: id },
    });
  await expect(
    scope.delivery.requestRecoveryIntent(id, request, testOperator),
  ).rejects.toMatchObject({ code: "PAUSED" });
  const reached = createRecoveryInspector({
    readApplication: async () =>
      forumApplication(deliveryOperationId(id), detail.environment.id),
  });
  await expect(
    scope.delivery.requestRecoveryIntent(id, request, testOperator, reached),
  ).rejects.toMatchObject({ code: "INVALID" });
  expect(await intents()).toBe(0);
  const prior = createRecoveryInspector({
    readApplication: async () =>
      forumApplication(
        "91078308-225c-4449-80f6-cc64a7b6e894",
        detail.environment.id,
      ),
  });
  const intent = await scope.delivery.requestRecoveryIntent(
    id,
    request,
    testOperator,
    prior,
  );
  expect(intent).toMatchObject({ kind: "argo", deploymentId: id });
});

test("Application readback settles a Forum release only when its sync request never reached an operation (AI-884)", async () => {
  const { id } = await refusedForumRelease();
  const detail = await scope.delivery.detail(id);
  const prior = createRecoveryInspector({
    readApplication: async () =>
      forumApplication(
        "91078308-225c-4449-80f6-cc64a7b6e894",
        detail.environment.id,
      ),
  });
  const evidence = await prior(detail, {
    operationId: priorOperationId,
    reason,
  });
  expect(evidence[0]?.summary).toContain("never reached an operation");
  const own = createRecoveryInspector({
    readApplication: async () =>
      forumApplication(deliveryOperationId(id), detail.environment.id),
  });
  await expect(own(detail, { reason })).rejects.toMatchObject({
    code: "INVALID",
    message: expect.stringContaining("specialized recovery procedure"),
  });
});

test("Application readback settles a Forum release that failed during step-apply-safety before sync", async () => {
  const { id, generation } = await refusedForumRelease([
    ["step-apply-safety", "running"],
  ]);
  const detail = await scope.delivery.detail(id);
  const priorRequestId = "91078308-225c-4449-80f6-cc64a7b6e894";
  const completedJob = {
    kind: "Job",
    name: "storm-forum-release-prior",
    namespace: "storm-forum",
  };
  const syncedJobResult = {
    ...completedJob,
    status: "Synced",
    hookPhase: "Succeeded",
  };
  const request = {
    requestId: `${id}/argo`,
    reason: "Argo API returned HTTP 530 during step-apply-safety read",
    expectedGeneration: generation,
    expectedKind: "argo" as const,
  };

  // Without the independent reader, no intent opens.
  await expect(
    scope.delivery.requestRecoveryIntent(id, request, testOperator),
  ).rejects.toMatchObject({ code: "PAUSED" });

  // Live Application carrying this deployment's request fails closed.
  const own = createRecoveryInspector({
    readApplication: async () =>
      forumApplication(deliveryOperationId(id), detail.environment.id),
  });
  await expect(
    scope.delivery.requestRecoveryIntent(id, request, testOperator, own),
  ).rejects.toMatchObject({ code: "CONFLICT" });

  // Unsettled Jobs fail closed: Progressing health, missing syncResult proof, or Failed operation.
  for (const application of [
    forumApplication(priorRequestId, detail.environment.id, {
      resources: [{ ...completedJob, health: { status: "Progressing" } }],
      syncResultResources: [syncedJobResult],
    }),
    forumApplication(priorRequestId, detail.environment.id, {
      resources: [completedJob],
      syncResultResources: [],
    }),
    forumApplication(priorRequestId, detail.environment.id, {
      phase: "Failed",
      resources: [completedJob],
      syncResultResources: [syncedJobResult],
    }),
  ]) {
    const unsettled = createRecoveryInspector({
      readApplication: async () => application,
    });
    await expect(
      scope.delivery.requestRecoveryIntent(
        id,
        request,
        testOperator,
        unsettled,
      ),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringContaining("unsettled Job"),
    });
  }

  expect(
    await scope.cluster.database.recoveryIntent.count({
      where: { deploymentId: id },
    }),
  ).toBe(0);

  // Completed prior Job without health but matched by Succeeded syncResult settles cleanly.
  const prior = createRecoveryInspector({
    readApplication: async () =>
      forumApplication(priorRequestId, detail.environment.id, {
        resources: [completedJob],
        syncResultResources: [syncedJobResult],
      }),
  });
  const intent = await scope.delivery.requestRecoveryIntent(
    id,
    request,
    testOperator,
    prior,
  );
  expect(intent).toMatchObject({ kind: "argo", deploymentId: id });
  const evidence = await prior(detail, {
    operationId: priorOperationId,
    reason: request.reason,
  });
  expect(evidence[0]?.summary).toContain("no sync requested");
  const settled = await scope.delivery.settleArgoIntent(
    intent.id,
    request.reason,
    testOperator,
    evidence,
  );
  expect(settled.recoveryRequired).toBe(false);
});
