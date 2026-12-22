import { afterAll, beforeAll, expect, test } from "vitest";
import { randomUUID } from "node:crypto";
import { Delivery } from "#infrastructure/delivery.ts";
import { fingerprint } from "#infrastructure/delivery-records.ts";
import { KubernetesStatusError } from "#infrastructure/kubernetes/projected-identity.ts";
import { createRecoveryInspector } from "#infrastructure/recovery.ts";
import {
  deliveryWorkflowId,
  PipelineRevisionSchema,
  type DeploymentDetail,
} from "#shared/contract.ts";
import { renderApplication } from "#shared/model/application-render.ts";
import { KubernetesApplicationRecipeSchema } from "#shared/model/recipe-contract.ts";
import { deliveryOperationId } from "#shared/operation-id.ts";
import { arcadeRegistration, publishCiRunner } from "#testing/model-fixture.ts";
import { createTestDatabase } from "#testing/postgres.ts";
import {
  seedDelivery,
  testExecutor,
  testOperator,
  testPublisher,
} from "#testing/seed.ts";
import { registerTestService } from "#testing/services.ts";
import {
  ARTIFACTS_FIRST_RELEASE,
  createFirstReleaseNamespaceReader,
} from "./first-release-native.ts";

const fixture = ARTIFACTS_FIRST_RELEASE;
const recipe = PipelineRevisionSchema.omit({ createdAt: true })
  .extend({ definition: KubernetesApplicationRecipeSchema })
  .parse(
    await Bun.file(
      new URL(
        "../../../registrations/v2/artifacts/prod/recipe.json",
        import.meta.url,
      ),
    ).json(),
  );
const reason = "The guarded sync never produced a native Argo operation";
const ownedResources = [
  { group: "", kind: "Namespace", name: "artifacts" },
  { group: "", kind: "Service", name: "artifacts" },
  { group: "acid.zalan.do", kind: "postgresql", name: "artifacts-postgresql" },
  { group: "apps", kind: "Deployment", name: "artifacts" },
  {
    group: "monitoring.coreos.com",
    kind: "ServiceMonitor",
    name: "artifacts-service-monitor",
  },
  {
    group: "networking.k8s.io",
    kind: "Ingress",
    name: "artifacts-artifacts-content-ingress-ingress",
  },
  {
    group: "networking.k8s.io",
    kind: "Ingress",
    name: "artifacts-artifacts-ingress-ingress",
  },
  {
    group: "networking.k8s.io",
    kind: "NetworkPolicy",
    name: "artifacts-app-netpol",
  },
  {
    group: "networking.k8s.io",
    kind: "NetworkPolicy",
    name: "artifacts-pg-netpol",
  },
  {
    group: "onepassword.com",
    kind: "OnePasswordItem",
    name: "artifacts-artifacts-seaweedfs-1p",
  },
  {
    group: "onepassword.com",
    kind: "OnePasswordItem",
    name: "dockerhub-pull-artifacts",
  },
];

function fixtureApplication(
  body: ReturnType<typeof renderApplication>,
  created: string,
  hydrated: string,
) {
  const { finalizers: _omittedFinalizers, ...metadata } = body.metadata;
  const { ignoreDifferences: _omittedDifferences, ...spec } = body.spec;
  return {
    apiVersion: body.apiVersion,
    kind: body.kind,
    metadata: {
      ...metadata,
      annotations: {
        ...metadata.annotations,
        "argocd.argoproj.io/hydrate": "hard",
        "argocd.argoproj.io/hydrate-timestamp": hydrated,
      },
      uid: randomUUID(),
      generation: 94,
      resourceVersion: "336544995",
      creationTimestamp: created,
    },
    spec,
    status: {
      health: { status: "Missing" },
      sourceHydrator: {},
      reconciledAt: new Date().toISOString(),
      sync: {
        status: "OutOfSync",
        revision: fixture.version,
        comparedTo: { source: spec.source, destination: spec.destination },
      },
      resources: ownedResources.map((resource) => ({
        ...resource,
        ...(resource.kind === "Namespace" ? {} : { namespace: "artifacts" }),
        status: "OutOfSync",
      })),
    },
  };
}

async function prepareInitialFailure(
  delivery: Delivery,
  database: Awaited<ReturnType<typeof createTestDatabase>>["database"],
) {
  await registerTestService(database, "artifacts");
  await database.pipeline.create({
    data: { id: recipe.id, definition: recipe.definition },
  });
  await database.configuration.create({
    data: { id: "artifacts/prod/1", content: {} },
  });
  await database.environment.create({
    data: {
      id: fixture.environment,
      serviceId: "artifacts",
      name: "prod",
      application: fixture.application,
      pipelineRevisionId: recipe.id,
      declaredConfigurationId: "artifacts/prod/1",
      automatic: true,
    },
  });
  const built = await delivery.publish(
    {
      requestId: "publish/artifacts-first-release",
      serviceId: "artifacts",
      sourceRevision: "1".repeat(40),
      ciUrl: "https://woodpecker.sjer.red/repos/1/pipeline/1020626",
      verifiedAt: new Date().toISOString(),
      artifacts: [
        {
          id: "artifacts/chart",
          component: fixture.component,
          kind: "chart",
          uri: fixture.uri,
          version: fixture.version,
          digest: fixture.digest,
        },
        {
          id: "artifacts/image",
          component: "image:artifacts",
          kind: "image",
          uri: "docker.io/shepherdjerred/artifacts",
          version: fixture.version,
          digest:
            "sha256:427b19c7da34b2d45c29601fcd402486cc31a0173a542e37bb2e90559ad228cd",
        },
      ],
    },
    testPublisher,
    { repositoryId: 1, pipelineNumber: 1_020_626 },
  );
  await delivery.qualify(built.buildId, "verified", testExecutor);
  const [set] = await delivery.versions("artifacts");
  if (set === undefined) throw new Error("Expected the frozen Artifacts set");
  const deployment = await delivery.createDeployment(
    {
      requestId: "artifacts/first-deploy",
      environmentId: fixture.environment,
      versionSetRevisionId: set.id,
      expectedGeneration: 0,
      kind: "deploy",
    },
    testOperator,
  );
  const executor = {
    workflowId: deliveryWorkflowId(deployment.id),
    workflowRunId: randomUUID(),
  };
  await delivery.claim(deployment.id, testExecutor, undefined, executor);
  const operationId = deliveryOperationId(deployment.id);
  const body = renderApplication({
    recipe: recipe.definition,
    environmentId: fixture.environment,
    configuration: {},
    artifacts: set.components,
  });
  const digest =
    "a8bad9893b091db0a6d35c849ce4c70f6f276025dfba5c841d7c603f5e9e93aa";
  expect(fingerprint(body)).toBe(digest);
  await delivery.stage(
    deployment.id,
    {
      key: "step-apply-safety",
      status: "running",
      operationId,
      message: "step-apply-safety: running",
      evidence: [],
      executor,
    },
    testExecutor,
  );
  await delivery.stage(
    deployment.id,
    {
      key: "step-apply-safety",
      status: "succeeded",
      operationId,
      message: "step-apply-safety: succeeded",
      executor,
      evidence: [
        {
          kind: "preflight",
          operationId,
          summary: `Source artifacts/chart bytes match ${fixture.digest}`,
        },
        {
          kind: "preflight",
          operationId,
          summary: `Application artifacts created from the recipe's full body (sha256 ${digest}); managed resources at ${fixture.version} are apply-safe`,
        },
      ],
    },
    testExecutor,
  );
  await delivery.stage(
    deployment.id,
    {
      key: "step-sync",
      status: "running",
      operationId,
      message: "step-sync: running",
      evidence: [],
      executor,
    },
    testExecutor,
  );
  await delivery.finish(
    deployment.id,
    {
      status: "failed",
      message: "External operation may still be active",
      recoveryRequired: true,
      evidence: [],
      executor,
    },
    testExecutor,
  );
  const detail = await delivery.detail(deployment.id);
  const startedAt = detail.stages.find(
    (stage) => stage.key === "step-apply-safety",
  )?.startedAt;
  const sync = detail.stages.find((stage) => stage.key === "step-sync");
  if (startedAt === undefined || startedAt === null || sync === undefined)
    throw new Error("Expected a recorded creation window");
  const created = new Date(
    Math.floor(Date.parse(startedAt) / 1000) * 1000,
  ).toISOString();
  return {
    detail,
    native: fixtureApplication(body, created, sync.updatedAt),
    operationId,
  };
}

let cluster: Awaited<ReturnType<typeof createTestDatabase>> | undefined;
let delivery: Delivery;
let failed: Awaited<ReturnType<typeof prepareInitialFailure>>;

beforeAll(async () => {
  const created = await createTestDatabase();
  cluster = created;
  delivery = new Delivery(created.database);
  await seedDelivery(delivery, arcadeRegistration);
  await publishCiRunner(delivery);
  failed = await prepareInitialFailure(delivery, created.database);
}, 60_000);

afterAll(async () => {
  await cluster?.close();
});

test.each([
  [
    "wrong Delivery generation",
    (detail: DeploymentDetail) => {
      detail.environment.generation = 1;
    },
  ],
  [
    "earlier accepted selection",
    (detail: DeploymentDetail) => {
      detail.environment.acceptedDeploymentId = "earlier-release";
    },
  ],
  [
    "another executor",
    (detail: DeploymentDetail) => {
      detail.deployment.workflowId = "delivery/another";
    },
  ],
  [
    "another sync identity",
    (detail: DeploymentDetail) => {
      detail.stages.find((row) => row.key === "step-sync")!.operationId =
        randomUUID();
    },
  ],
  [
    "another chart digest",
    (detail: DeploymentDetail) => {
      detail.versionSet.components[fixture.component]!.digest =
        `sha256:${"0".repeat(64)}`;
    },
  ],
  [
    "copied receipt from another stage",
    (detail: DeploymentDetail) => {
      const receipt = detail.evidence.find((item) =>
        item.summary.startsWith("Application "),
      )!;
      receipt.id = receipt.id.replace(
        "stage/step-apply-safety",
        "stage/step-sync",
      );
    },
  ],
  [
    "edited creation receipt",
    (detail: DeploymentDetail) => {
      const receipt = detail.evidence.find((item) =>
        item.summary.startsWith("Application "),
      )!;
      receipt.summary = receipt.summary.replace("created", "updated");
    },
  ],
  [
    "ambiguous duplicate creation receipt",
    (detail: DeploymentDetail) => {
      const receipt = detail.evidence.find((item) =>
        item.summary.startsWith("Application "),
      )!;
      detail.evidence.push({
        ...receipt,
        id: receipt.id.replace(/\/\d+$/u, "/2"),
      });
    },
  ],
])("keeps ownership for %s", async (_name, edit) => {
  const detail = structuredClone(failed.detail);
  edit(detail);
  const inspect = createRecoveryInspector({
    readApplication: async () => failed.native,
    readFirstReleaseNamespace: async () => {
      throw new Error("Unexpected namespace read");
    },
  });
  await expect(inspect(detail, { reason })).rejects.toMatchObject({
    code: "CONFLICT",
  });
});

test.each([
  [
    "a later copy of the Application",
    (native: typeof failed.native) => ({
      ...native,
      metadata: {
        ...native.metadata,
        uid: randomUUID(),
        creationTimestamp: "2099-01-01T00:00:00Z",
      },
    }),
  ],
  [
    "added metadata",
    (native: typeof failed.native) => ({
      ...native,
      metadata: {
        ...native.metadata,
        annotations: {
          ...native.metadata.annotations,
          unrelated: "modified",
        },
      },
    }),
  ],
  [
    "an enabled automated sync",
    (native: typeof failed.native) => ({
      ...native,
      spec: {
        ...native.spec,
        syncPolicy: {
          ...native.spec.syncPolicy,
          automated: { enabled: true },
        },
      },
    }),
  ],
  [
    "an extra destination field",
    (native: typeof failed.native) => ({
      ...native,
      spec: {
        ...native.spec,
        destination: { ...native.spec.destination, name: "elsewhere" },
      },
    }),
  ],
  [
    "a pending operation",
    (native: typeof failed.native) => ({
      ...native,
      operation: { sync: {} },
    }),
  ],
  [
    "a prior operation",
    (native: typeof failed.native) => ({
      ...native,
      status: { ...native.status, operationState: { phase: "Failed" } },
    }),
  ],
  [
    "a prior history entry",
    (native: typeof failed.native) => ({
      ...native,
      status: { ...native.status, history: [{ id: 0 }] },
    }),
  ],
  [
    "a stale comparison",
    (native: typeof failed.native) => ({
      ...native,
      status: { ...native.status, reconciledAt: "2020-01-01T00:00:00Z" },
    }),
  ],
  [
    "a comparison that omits a resource",
    (native: typeof failed.native) => ({
      ...native,
      status: {
        ...native.status,
        resources: native.status.resources.slice(1),
      },
    }),
  ],
  [
    "an unexpected cluster-scoped object",
    (native: typeof failed.native) => ({
      ...native,
      status: {
        ...native.status,
        resources: native.status.resources.map((entry) =>
          entry.kind === "Namespace"
            ? { ...entry, kind: "ClusterRole" }
            : entry,
        ),
      },
    }),
  ],
])("keeps ownership for %s", async (_name, edit) => {
  const inspect = createRecoveryInspector({
    readApplication: async () => edit(failed.native),
    readFirstReleaseNamespace: async () => {
      throw new Error("Unexpected namespace read");
    },
  });
  await expect(inspect(failed.detail, { reason })).rejects.toMatchObject({
    code: "CONFLICT",
  });
});

test("refuses absence claims from an unreadable or existing namespace", async () => {
  const readApplication = async () => failed.native;
  await expect(
    createRecoveryInspector({ readApplication })(failed.detail, { reason }),
  ).rejects.toMatchObject({ code: "PAUSED" });
  const forbidden = createFirstReleaseNamespaceReader(async () => {
    throw new KubernetesStatusError(403);
  });
  await expect(
    createRecoveryInspector({
      readApplication,
      readFirstReleaseNamespace: forbidden,
    })(failed.detail, { reason }),
  ).rejects.toMatchObject({ code: "PAUSED" });
  const exists = createFirstReleaseNamespaceReader(async () => ({
    metadata: { name: "artifacts" },
  }));
  await expect(
    createRecoveryInspector({
      readApplication,
      readFirstReleaseNamespace: exists,
    })(failed.detail, { reason }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(exists("unregistered")).rejects.toMatchObject({
    code: "PAUSED",
  });
});

test("refuses a changed Application during the namespace read", async () => {
  let calls = 0;
  const inspect = createRecoveryInspector({
    readApplication: async () =>
      ++calls === 1
        ? failed.native
        : {
            ...failed.native,
            metadata: {
              ...failed.native.metadata,
              resourceVersion: "336544996",
            },
          },
    readFirstReleaseNamespace: createFirstReleaseNamespaceReader(
      async () => null,
    ),
  });
  await expect(inspect(failed.detail, { reason })).rejects.toMatchObject({
    code: "CONFLICT",
    message: expect.stringContaining("changed during"),
  });
});

test("releases the exact recovery lock while retaining the failed generation-0 deployment", async () => {
  const reads: string[] = [];
  const inspect = createRecoveryInspector({
    readApplication: async (name) => {
      reads.push(name);
      return failed.native;
    },
    readFirstReleaseNamespace: createFirstReleaseNamespaceReader(
      async (path) => {
        reads.push(path);
        return null;
      },
    ),
  });
  const { id } = failed.detail.deployment;
  const intent = `argo/auto-${id}`;
  const { opened } = await delivery.openAutomaticRecoveryIntents();
  expect(opened).toEqual([intent]);
  expect(await delivery.settleAutomaticArgoIntents(inspect)).toEqual([intent]);
  expect(reads).toEqual([
    "artifacts",
    "/api/v1/namespaces/artifacts",
    "artifacts",
  ]);
  const recovered = await delivery.detail(id);
  expect(recovered.deployment).toMatchObject({
    status: "failed",
    recoveryRequired: false,
  });
  expect(recovered.environment).toMatchObject({
    generation: 0,
    activeDeploymentId: null,
    acceptedVersionSetRevisionId: null,
  });
  expect(recovered.evidence).toContainEqual(
    expect.objectContaining({
      kind: "reconciliation",
      operationId: failed.operationId,
      summary: expect.stringContaining(
        "destination namespace artifacts is absent",
      ),
    }),
  );
});
