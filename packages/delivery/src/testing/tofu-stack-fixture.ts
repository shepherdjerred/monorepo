import type { useDeliveryFixture } from "./delivery-fixture.ts";
import { publishCiRunner } from "./model-fixture.ts";
import { registerTestService } from "./services.ts";
import { publishVerifiedSet } from "./published-set.ts";
import { testExecutor, testOperator } from "./seed.ts";
import type { ExecutorIdentity } from "#shared/contract.ts";

type Context = ReturnType<typeof useDeliveryFixture>;

/** The native plan Job a stack deployment's plan step records as its intent. */
export const stackPlanJob = {
  namespace: "delivery-platform-jobs" as const,
  name: `delivery-${"9".repeat(40)}`,
  uid: "33333333-3333-4333-8333-333333333333",
  specFingerprint: "f".repeat(64),
};

/**
 * Requests a deploy of a model tofu recipe (plan,
 * approve, apply) from its stack archive. `override` moves the service's
 * lineage first, so the selection is non-eligible and needs one (H4).
 */
export async function requestStackDeployment(
  context: Context,
  options: {
    approvalPolicy?: "none" | "required";
    override?: boolean;
    stack?: "anthropic" | "cloudflare" | "discord";
  } = {},
) {
  const db = context.cluster.database;
  const stack = options.stack ?? "cloudflare";
  const service = `tofu-${stack}`;
  const revision = `${service}/1`;
  const environment = `${service}/prod`;
  const component = `archive:${service}`;
  await registerTestService(db, service);
  await publishCiRunner(context.delivery);
  await db.pipeline.create({
    data: {
      id: revision,
      definition: {
        kind: "tofu",
        stack,
        archiveComponent: component,
        runner: { service: "ci", component: "image:ci-base" },
        steps: ["plan", "approve", "apply"].map((kind) => ({
          kind,
          instance: `stack:${stack}`,
        })),
        sharedLock: "platform",
      },
    },
  });
  await db.configuration.create({
    data: { id: revision, content: {} },
  });
  await db.environment.create({
    data: {
      id: environment,
      serviceId: service,
      name: "prod",
      pipelineRevisionId: revision,
      declaredConfigurationId: revision,
      approvalPolicy: options.approvalPolicy ?? "none",
    },
  });
  const { set, buildId } = await publishVerifiedSet(context, {
    serviceId: service,
    pipelineNumber: 91,
    sourceRevision: "c".repeat(40),
    artifacts: [
      {
        id: `${service}/archive`,
        component,
        kind: "archive",
        uri: `s3://delivery-artifacts/tofu/${stack}/${"c".repeat(64)}.tar`,
        version: "c".repeat(40),
        digest: `sha256:${"c".repeat(64)}`,
      },
    ],
  });
  if (options.override === true)
    await db.service.update({
      where: { id: service },
      data: { lineage: "f".repeat(64) },
    });
  const deployment = await context.delivery.createDeployment(
    {
      requestId: crypto.randomUUID(),
      environmentId: environment,
      versionSetRevisionId: set.id,
      expectedGeneration: 0,
      kind: "deploy",
      ...(options.override === true ? { override: true } : {}),
    },
    testOperator,
  );
  return { deployment, buildId };
}

/** Claims a queued stack deployment and records its plan step's native Job. */
export async function startStackPlan(
  context: Context,
  deploymentId: string,
  executor?: ExecutorIdentity,
) {
  await context.delivery.claim(deploymentId, testExecutor, undefined, executor);
  await context.delivery.stage(
    deploymentId,
    {
      key: "step-plan",
      status: "running",
      operationId: stackPlanJob.name,
      message: JSON.stringify({ ...stackPlanJob, requestId: deploymentId }),
      evidence: [],
      ...(executor === undefined ? {} : { executor }),
    },
    testExecutor,
  );
}

/** The saved plan the plan step's Job reports for a stack deployment. */
export function savedStackPlan(
  deploymentId: string,
  buildId: string,
  stack: "anthropic" | "cloudflare" | "discord" = "cloudflare",
) {
  const now = Date.now();
  return {
    receipt: {
      schema: "delivery-tofu-plan/v1" as const,
      deploymentId,
      sourceBuildId: buildId,
      sourceRevision: "c".repeat(40),
      stack,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 60 * 60 * 1000).toISOString(),
      planDigest: `sha256:${"7".repeat(64)}`,
      state: { lineage: "lineage-1", serial: 4 },
      nativeJob: { ...stackPlanJob, requestId: deploymentId },
      changes: { create: 1, update: 0, delete: 0, replace: 0 },
    },
    encryptedPlan: {
      algorithm: "aes-256-gcm" as const,
      salt: btoa("s".repeat(16)),
      iv: btoa("i".repeat(12)),
      tag: btoa("t".repeat(16)),
      ciphertext: btoa("plan"),
    },
  };
}

/** Ends at a real saved plan and freezes a native approval wait. */
export async function quarantineSavedStackPlan(
  context: Context,
  status: "canceled" | "failed",
  approved = false,
  stack: "anthropic" | "discord" = "anthropic",
) {
  const { deployment, buildId } = await requestStackDeployment(context, {
    stack,
  });
  const executor = {
    workflowId: `delivery/${deployment.id}`,
    workflowRunId: crypto.randomUUID(),
  };
  await startStackPlan(context, deployment.id, executor);
  const original = savedStackPlan(deployment.id, buildId, stack);
  await context.delivery.recordTofuPlan(original, testExecutor);
  await context.delivery.stage(
    deployment.id,
    {
      key: "step-plan",
      status: "succeeded",
      operationId: stackPlanJob.name,
      message: JSON.stringify(original.receipt.nativeJob),
      evidence: [],
      executor,
    },
    testExecutor,
  );
  await context.delivery.stage(
    deployment.id,
    {
      key: "step-approve",
      status: "running",
      operationId: original.receipt.planDigest,
      message: "Waiting for a human decision",
      evidence: [],
      executor,
    },
    testExecutor,
  );
  if (approved)
    await context.delivery.approveTofuPlan(
      deployment.id,
      {
        decision: "approved",
        planDigest: original.receipt.planDigest,
        reason: "Approval before the executor ended",
      },
      testOperator,
    );
  if (status === "canceled")
    await context.delivery.cancel(deployment.id, testOperator);
  await context.delivery.finish(
    deployment.id,
    {
      status,
      message: "Executor ended with its saved plan",
      recoveryRequired: true,
      evidence: [],
      executor,
    },
    testExecutor,
  );
  return { deployment, executor, original };
}

/** Ends with an approved plan whose apply Job failed, still holding the platform lock. */
export async function quarantineFailedStackApply(
  context: Context,
  stack: "anthropic" | "discord",
) {
  const { deployment, buildId } = await requestStackDeployment(context, {
    stack,
  });
  await startStackPlan(context, deployment.id);
  const original = savedStackPlan(deployment.id, buildId, stack);
  const applyJob = {
    ...stackPlanJob,
    name: `delivery-${"6".repeat(40)}`,
    uid: "77777777-7777-4777-8777-777777777777",
    requestId: deployment.id,
  };
  const stage = async (
    key: string,
    status: "running" | "succeeded",
    record: { operationId: string; message: string },
  ) => {
    await context.delivery.stage(
      deployment.id,
      { key, status, ...record, evidence: [] },
      testExecutor,
    );
  };
  await context.delivery.recordTofuPlan(original, testExecutor);
  await stage("step-plan", "succeeded", {
    operationId: stackPlanJob.name,
    message: JSON.stringify(original.receipt.nativeJob),
  });
  const approval = { operationId: original.receipt.planDigest };
  await stage("step-approve", "running", {
    ...approval,
    message: "Waiting for a human decision",
  });
  await context.delivery.approveTofuPlan(
    deployment.id,
    {
      decision: "approved",
      planDigest: original.receipt.planDigest,
      reason: "Approved the exact saved plan",
    },
    testOperator,
  );
  await stage("step-approve", "succeeded", {
    ...approval,
    message: "step-approve: succeeded",
  });
  await stage("step-apply", "running", {
    operationId: applyJob.name,
    message: JSON.stringify(applyJob),
  });
  await context.delivery.finish(
    deployment.id,
    {
      status: "failed",
      message: "The provider refused the apply",
      recoveryRequired: true,
      evidence: [],
    },
    testExecutor,
  );
  return { deployment, original, applyJob };
}

const environmentId = "temporal-workers/prod";
const recipeId = "temporal-workers/proof-fixture";

/** An accepted `temporal-workers/prod` release: the qualified executor a recovery Job pins. */
export async function acceptTemporalWorker(context: Context, number: number) {
  await registerTestService(context.cluster.database, "temporal-workers");
  await context.delivery.registerPipeline(
    recipeId,
    {
      kind: "manual",
      reason: "Disposable fixture for accepted recovery executor provenance",
    },
    testOperator,
  );
  const db = context.cluster.database;
  await db.configuration.upsert({
    where: { id: recipeId },
    create: { id: recipeId, content: {} },
    update: {},
  });
  const environment = await db.environment.upsert({
    where: { id: environmentId },
    create: {
      id: environmentId,
      serviceId: "temporal-workers",
      name: "prod",
      application: "temporal-workers",
      pipelineRevisionId: recipeId,
      declaredConfigurationId: recipeId,
      automatic: false,
    },
    update: {},
  });
  const imageDigest = `sha256:${number.toString(16).padStart(64, "0")}`;
  const artifactId = `executor/worker/${String(number)}`;
  const sourceRevision = number.toString(16).padEnd(40, "0");
  const { set, buildId } = await publishVerifiedSet(context, {
    requestId: `publish/${artifactId}`,
    serviceId: "temporal-workers",
    pipelineNumber: number,
    sourceRevision,
    artifacts: [
      {
        id: artifactId,
        component: "image:temporal-worker",
        kind: "image",
        uri: "docker.io/shepherdjerred/temporal-worker",
        version: `2.0.0-${String(number)}`,
        digest: imageDigest,
        runtimeDigests: [imageDigest],
      },
    ],
  });
  const deployment = await context.delivery.createDeployment(
    {
      requestId: `accept/${artifactId}`,
      environmentId,
      versionSetRevisionId: set.id,
      expectedGeneration: environment.generation,
      kind: "deploy",
    },
    testOperator,
  );
  await context.delivery.claim(deployment.id, testExecutor);
  await context.delivery.finish(
    deployment.id,
    {
      status: "succeeded",
      message: "Accepted independently qualified worker fixture",
      recoveryRequired: false,
      observedRevisionId: set.id,
      evidence: [
        { kind: "reconciliation", summary: "Qualified worker fixture rollout" },
        { kind: "acceptance", summary: "Exact worker artifact is live" },
      ],
    },
    testExecutor,
  );
  return {
    acceptedDeploymentId: deployment.id,
    artifactId,
    buildId,
    sourceRevision,
    imageDigest,
  };
}
