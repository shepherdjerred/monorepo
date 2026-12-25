import { expect, test } from "vitest";
import { useDeliveryFixture } from "#testing/delivery-fixture.ts";
import { testExecutor, testOperator } from "#testing/seed.ts";
import {
  acceptTemporalWorker,
  quarantineFailedStackApply,
  requestStackDeployment,
  savedStackPlan,
  stackPlanJob,
  startStackPlan,
} from "#testing/tofu-stack-fixture.ts";

const context = useDeliveryFixture();

/** A model tofu deployment whose plan Job result was lost: failed, recovery-required, locks held. */
async function quarantinedStack() {
  const { deployment, buildId } = await requestStackDeployment(context);
  await startStackPlan(context, deployment.id);
  await context.delivery.finish(
    deployment.id,
    {
      status: "failed",
      message: "Lost the plan Job's result",
      recoveryRequired: true,
      evidence: [],
    },
    testExecutor,
  );
  const detail = await context.delivery.detail(deployment.id);
  const intent = await context.delivery.requestRecoveryIntent(
    deployment.id,
    {
      requestId: "stack/recovery/1",
      reason: "Inspect the stack after its plan Job's result was lost",
      expectedGeneration: detail.environment.generation,
    },
    testOperator,
  );
  return { deployment, buildId, intent };
}

/** The recovery plan Job a platform recovery records before saving its plan. */
const recoveryJob = {
  namespace: "delivery-platform-jobs" as const,
  name: `delivery-${"8".repeat(40)}`,
  uid: "44444444-4444-4444-8444-444444444444",
  specFingerprint: "e".repeat(64),
  requestId: "stack/recovery/1",
};

/** A recovery plan of the stack, saved by the recovery's own plan Job. */
function recoveryPlan(sourceBuildId: string) {
  const { receipt, encryptedPlan } = savedStackPlan(
    "stack/recovery/1",
    sourceBuildId,
  );
  const { deploymentId: _deploymentId, ...fields } = receipt;
  return {
    receipt: {
      ...fields,
      schema: "delivery-tofu-recovery-plan/v1" as const,
      recoveryIntentId: "stack/recovery/1",
      nativeJob: recoveryJob,
    },
    encryptedPlan,
  };
}

test("an intent asked for as argo opens nothing for a platform recovery", async () => {
  const { deployment } = await requestStackDeployment(context);
  await startStackPlan(context, deployment.id);
  await context.delivery.finish(
    deployment.id,
    {
      status: "failed",
      message: "Lost the plan Job's result",
      recoveryRequired: true,
      evidence: [],
    },
    testExecutor,
  );
  const detail = await context.delivery.detail(deployment.id);
  await expect(
    context.delivery.requestRecoveryIntent(
      deployment.id,
      {
        requestId: "stack/recovery/argo",
        reason: "Settle what looks like an ordinary Argo operation",
        expectedGeneration: detail.environment.generation,
        expectedKind: "argo",
      },
      testOperator,
    ),
  ).rejects.toMatchObject({
    code: "INVALID",
    message: expect.stringMatching(/platform intent, not argo/u),
  });
  expect(
    await context.cluster.database.recoveryIntent.count({
      where: { deploymentId: deployment.id },
    }),
  ).toBe(0);
});

test("a failed model tofu deployment settles through platform recovery at its frozen stack source", async () => {
  const { deployment, intent } = await quarantinedStack();
  // It has no Application, so platform recovery reads it, not Argo.
  expect(intent.kind).toBe("platform");
  const recovery = await context.delivery.platformRecovery(
    intent.id,
    testOperator,
  );
  const desired = recovery.expectedSettlements.desired;
  if (desired === undefined) throw new Error("Expected a desired settlement");
  // Before a plan is saved or apply starts, both desired and pre-effect readonly settlements exist.
  expect(Object.keys(recovery.expectedSettlements).sort()).toEqual([
    "desired",
    "readonly",
  ]);
  const proof = {
    expectedEnvironmentGeneration:
      recovery.intent.expectedEnvironmentGeneration,
    snapshotFingerprint: recovery.intent.snapshotFingerprint,
    observedAt: new Date().toISOString(),
    sourceWorkflow: {
      workflowId: `delivery/${deployment.id}`,
      status: "FAILED" as const,
    },
    nativeJobs: [
      {
        ...stackPlanJob,
        requestId: deployment.id,
        status: "Complete" as const,
        podsAbsent: false,
      },
    ],
    settlement: { state: "desired" as const, fingerprint: desired },
    proofSummary:
      "Independent fixed-source OpenTofu cloudflare observation with zero proposed changes",
  };
  // The recorded plan Job must be independently settled first.
  await expect(
    context.delivery.completePlatformRecovery(
      intent.id,
      { ...proof, nativeJobs: [] },
      testExecutor,
    ),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  // A plan-only failure never started step-apply, so it holds only its stack target lock (AI-907).
  expect(await context.cluster.database.platformLock.count()).toBe(0);
  await context.delivery.completePlatformRecovery(
    intent.id,
    proof,
    testExecutor,
  );
  const after = await context.delivery.detail(deployment.id);
  expect(after.deployment).toMatchObject({
    status: "failed",
    recoveryRequired: false,
  });
  expect(after.environment.activeDeploymentId).toBeNull();
  expect(await context.cluster.database.platformLock.count()).toBe(0);
  expect(
    await context.cluster.database.targetLock.count({
      where: { deploymentId: deployment.id },
    }),
  ).toBe(0);
});

test("a model tofu recovery plan binds the frozen stack archive and follows the stack's policy", async () => {
  const { buildId, intent } = await quarantinedStack();
  await context.delivery.recordPlatformRecoveryNative(
    intent.id,
    { action: "plan", receipt: recoveryJob },
    testExecutor,
  );
  await expect(
    context.delivery.recordPlatformRecoveryPlan(
      intent.id,
      recoveryPlan("another-build"),
      testExecutor,
    ),
  ).rejects.toMatchObject({
    code: "INVALID",
    message:
      "Recovery plan differs from its original source, stack or checkpointed native Job",
  });
  const recorded = await context.delivery.recordPlatformRecoveryPlan(
    intent.id,
    recoveryPlan(buildId),
    testExecutor,
  );
  expect(recorded.sourceBuildId).toBe(buildId);
  const { intent: planned } = await context.delivery.platformRecovery(
    intent.id,
    testOperator,
  );
  if (planned.planFingerprint === null)
    throw new Error("Expected the recorded recovery plan");
  // cloudflare is an automatic stack: its recovery apply needs no approval.
  await expect(
    context.delivery.approvePlatformRecoveryPlan(
      intent.id,
      {
        planFingerprint: planned.planFingerprint,
        decision: "approved",
        reason: "Reviewed the exact recovery plan",
      },
      testOperator,
    ),
  ).rejects.toMatchObject({
    code: "INVALID",
    message:
      "Only existing reviewed-plan stack policy requires recovery approval",
  });
});

test("an unapplied model tofu deployment settles readonly without re-planning, while a saved plan requires forward convergence", async () => {
  const { deployment, intent } = await quarantinedStack();
  const recovery = await context.delivery.platformRecovery(
    intent.id,
    testOperator,
  );
  const readonly = recovery.expectedSettlements.readonly;
  if (readonly === undefined)
    throw new Error("Expected pre-effect readonly settlement");
  await context.delivery.completePlatformRecovery(
    intent.id,
    {
      expectedEnvironmentGeneration:
        recovery.intent.expectedEnvironmentGeneration,
      snapshotFingerprint: recovery.intent.snapshotFingerprint,
      observedAt: new Date().toISOString(),
      sourceWorkflow: {
        workflowId: `delivery/${deployment.id}`,
        status: "FAILED",
      },
      nativeJobs: [
        {
          ...stackPlanJob,
          requestId: deployment.id,
          status: "Failed",
          podsAbsent: true,
        },
      ],
      settlement: { state: "readonly", fingerprint: readonly },
      proofSummary:
        "Pre-effect OpenTofu cloudflare settlement: closed source Workflow, failed plan Job proved, no saved plan and zero apply stages",
    },
    testExecutor,
  );
  const settled = await context.delivery.detail(deployment.id);
  expect(settled.deployment).toMatchObject({
    status: "failed",
    recoveryRequired: false,
  });
  expect(settled.environment.activeDeploymentId).toBeNull();
  expect(settled.environment.acceptedDeploymentId).toBeNull();
  expect(await context.cluster.database.platformLock.count()).toBe(0);

  // Once a plan is saved (`step-plan` succeeded), readonly settlement is no longer offered.
  const next = await context.delivery.createDeployment(
    {
      requestId: "stack/after-readonly",
      environmentId: "tofu-cloudflare/prod",
      versionSetRevisionId: deployment.versionSetRevisionId,
      expectedGeneration: settled.environment.generation,
      kind: "deploy",
    },
    testOperator,
  );
  await startStackPlan(context, next.id);
  await context.delivery.recordTofuPlan(
    savedStackPlan(
      next.id,
      settled.versionSet.components["archive:tofu-cloudflare"]!.buildId,
    ),
    testExecutor,
  );
  await context.delivery.stage(
    next.id,
    {
      key: "step-plan",
      status: "succeeded",
      operationId: stackPlanJob.name,
      message: JSON.stringify({ ...stackPlanJob, requestId: next.id }),
      evidence: [],
    },
    testExecutor,
  );
  await context.delivery.finish(
    next.id,
    {
      status: "failed",
      message: "Failed after plan was saved",
      recoveryRequired: true,
      evidence: [],
    },
    testExecutor,
  );
  await acceptTemporalWorker(context, 101);
  const nextDetail = await context.delivery.detail(next.id);
  const nextIntent = await context.delivery.requestRecoveryIntent(
    next.id,
    {
      requestId: "stack/recovery/planned",
      reason: "Inspect the stack after its saved plan step succeeded",
      expectedGeneration: nextDetail.environment.generation,
    },
    testOperator,
  );
  const plannedRecovery = await context.delivery.platformRecovery(
    nextIntent.id,
    testOperator,
  );
  expect(Object.keys(plannedRecovery.expectedSettlements)).toEqual(["desired"]);
});

test("admitting recovery apply on a deferred-lock model tofu deployment acquires and retains the platform lock through settlement", async () => {
  const db = context.cluster.database;
  const { deployment, buildId } = await requestStackDeployment(context);
  await startStackPlan(context, deployment.id);
  const originalPlan = savedStackPlan(deployment.id, buildId);
  await context.delivery.recordTofuPlan(originalPlan, testExecutor);
  await context.delivery.stage(
    deployment.id,
    {
      key: "step-plan",
      status: "succeeded",
      operationId: stackPlanJob.name,
      message: JSON.stringify({ ...stackPlanJob, requestId: deployment.id }),
      evidence: [],
    },
    testExecutor,
  );
  await context.delivery.finish(
    deployment.id,
    {
      status: "failed",
      message: "Quarantined after saved plan before step-apply",
      recoveryRequired: true,
      evidence: [],
    },
    testExecutor,
  );
  expect(await db.platformLock.count()).toBe(0);
  await acceptTemporalWorker(context, 101);

  const detail = await context.delivery.detail(deployment.id);
  const intent = await context.delivery.requestRecoveryIntent(
    deployment.id,
    {
      requestId: "stack/recovery/1",
      reason: "Converge saved-plan stack failure under shared platform lock",
      expectedGeneration: detail.environment.generation,
    },
    testOperator,
  );
  await context.delivery.recordPlatformRecoveryNative(
    intent.id,
    { action: "plan", receipt: recoveryJob },
    testExecutor,
  );
  await context.delivery.recordPlatformRecoveryPlan(
    intent.id,
    recoveryPlan(buildId),
    testExecutor,
  );
  const applyJob = {
    namespace: "delivery-platform-jobs" as const,
    name: `delivery-${"9".repeat(40)}`,
    uid: "55555555-5555-4555-8555-555555555555",
    specFingerprint: "f".repeat(64),
    requestId: intent.id,
  };
  await context.delivery.recordPlatformRecoveryNative(
    intent.id,
    { action: "apply", receipt: applyJob },
    testExecutor,
  );
  const beforeAdmit = await context.delivery.platformRecovery(
    intent.id,
    testOperator,
  );
  if (beforeAdmit.intent.planFingerprint === null)
    throw new Error("Expected recorded recovery plan fingerprint");

  const admitInput = {
    expectedEnvironmentGeneration:
      beforeAdmit.intent.expectedEnvironmentGeneration,
    snapshotFingerprint: beforeAdmit.intent.snapshotFingerprint,
    observedAt: new Date().toISOString(),
    sourceWorkflow: {
      workflowId: `delivery/${deployment.id}`,
      status: "FAILED" as const,
    },
    nativeJobs: [
      {
        ...stackPlanJob,
        requestId: deployment.id,
        status: "Complete" as const,
        podsAbsent: false,
      },
      {
        ...recoveryJob,
        status: "Complete" as const,
        podsAbsent: false,
      },
    ],
    planFingerprint: beforeAdmit.intent.planFingerprint,
  };

  // Another deployment holding PlatformLock blocks recovery apply admission.
  const foreign = await db.deployment.create({
    data: {
      id: "foreign/platform-holder",
      requestId: "foreign/platform-holder",
      serviceId: deployment.serviceId,
      environmentId: deployment.environmentId,
      pipelineRevisionId: deployment.pipelineRevisionId,
      versionSetRevisionId: deployment.versionSetRevisionId,
      configurationId: deployment.configurationId,
      catalogRevision: deployment.catalogRevision,
      expectedGeneration: detail.environment.generation,
      kind: "deploy",
      status: "running",
      requestedBy: "operator",
      message: "Holding platform lock",
    },
  });
  await db.platformLock.create({
    data: { id: "platform", deploymentId: foreign.id },
  });
  await expect(
    context.delivery.admitPlatformRecoveryApply(
      intent.id,
      admitInput,
      testExecutor,
    ),
  ).rejects.toMatchObject({ code: "BUSY" });
  await db.platformLock.delete({ where: { id: "platform" } });

  // Admission reserves PlatformLock on the quarantined deployment and is idempotent on retry.
  await context.delivery.admitPlatformRecoveryApply(
    intent.id,
    admitInput,
    testExecutor,
  );
  expect(
    await db.platformLock.findUniqueOrThrow({ where: { id: "platform" } }),
  ).toMatchObject({ deploymentId: deployment.id });
  await context.delivery.admitPlatformRecoveryApply(
    intent.id,
    admitInput,
    testExecutor,
  );

  // Subsequent recovery checkpoints succeed with the acquired lock and fail closed if it is lost.
  const inspectJob = {
    namespace: "delivery-platform-jobs" as const,
    name: `delivery-${"a".repeat(40)}`,
    uid: "66666666-6666-4666-8666-666666666666",
    specFingerprint: "1".repeat(64),
    requestId: intent.id,
  };
  await context.delivery.recordPlatformRecoveryNative(
    intent.id,
    { action: "inspect", receipt: inspectJob },
    testExecutor,
  );
  const desired = beforeAdmit.expectedSettlements.desired;
  if (desired === undefined) throw new Error("Expected desired settlement");
  const completeInput = {
    expectedEnvironmentGeneration:
      beforeAdmit.intent.expectedEnvironmentGeneration,
    snapshotFingerprint: beforeAdmit.intent.snapshotFingerprint,
    observedAt: new Date().toISOString(),
    sourceWorkflow: {
      workflowId: `delivery/${deployment.id}`,
      status: "FAILED" as const,
    },
    nativeJobs: [
      ...admitInput.nativeJobs,
      { ...applyJob, status: "Complete" as const, podsAbsent: false },
      { ...inspectJob, status: "Complete" as const, podsAbsent: false },
    ],
    settlement: { state: "desired" as const, fingerprint: desired },
    proofSummary:
      "Independent fixed-source OpenTofu cloudflare observation after recovery apply",
  };

  await db.platformLock.delete({ where: { id: "platform" } });
  await expect(
    context.delivery.completePlatformRecovery(
      intent.id,
      completeInput,
      testExecutor,
    ),
  ).rejects.toMatchObject({ code: "CONFLICT" });

  await db.platformLock.create({
    data: { id: "platform", deploymentId: deployment.id },
  });
  await context.delivery.completePlatformRecovery(
    intent.id,
    completeInput,
    testExecutor,
  );
  expect(await db.platformLock.count()).toBe(0);
  expect(
    await db.targetLock.count({ where: { deploymentId: deployment.id } }),
  ).toBe(0);
});

test("a failed Discord apply settles at its original target and releases the platform lock without acceptance", async () => {
  const db = context.cluster.database;
  const { deployment, original, applyJob } = await quarantineFailedStackApply(
    context,
    "discord",
  );
  const executor = await acceptTemporalWorker(context, 101);
  expect(
    await db.platformLock.findUniqueOrThrow({ where: { id: "platform" } }),
  ).toMatchObject({ deploymentId: deployment.id });
  const detail = await context.delivery.detail(deployment.id);
  const intent = await context.delivery.requestPlatformRecovery(
    deployment.id,
    {
      requestId: "stack/recovery/original",
      reason: "Prove Discord refused the apply and nothing changed",
      expectedEnvironmentGeneration: detail.environment.generation,
    },
    testOperator,
  );
  // Later worker releases never move the pinned harness.
  await acceptTemporalWorker(context, 102);
  const recovery = await context.delivery.platformRecovery(
    intent.id,
    testOperator,
  );
  expect(recovery.intent.jobExecutor).toEqual(executor);
  expect(Object.keys(recovery.expectedSettlements).sort()).toEqual([
    "desired",
    "original",
    "quiescent",
  ]);
  const fingerprint = recovery.expectedSettlements.original;
  if (fingerprint === undefined) throw new Error("Expected original target");
  const inspectJob = { ...recoveryJob, requestId: intent.id };
  await context.delivery.recordPlatformRecoveryNative(
    intent.id,
    { action: "inspect", receipt: inspectJob },
    testExecutor,
  );
  const proof = {
    expectedEnvironmentGeneration:
      recovery.intent.expectedEnvironmentGeneration,
    snapshotFingerprint: recovery.intent.snapshotFingerprint,
    observedAt: new Date().toISOString(),
    sourceWorkflow: {
      workflowId: `delivery/${deployment.id}`,
      status: "FAILED" as const,
    },
    nativeJobs: [
      {
        ...original.receipt.nativeJob,
        status: "Complete" as const,
        podsAbsent: true,
      },
      { ...applyJob, status: "Failed" as const, podsAbsent: true },
      { ...inspectJob, status: "Complete" as const, podsAbsent: true },
    ],
    settlement: { state: "original" as const, fingerprint },
    proofSummary:
      "Original target from the authenticated saved plan matches fresh provider reads",
  };
  await expect(
    context.delivery.completePlatformRecovery(
      intent.id,
      {
        ...proof,
        settlement: { state: "original", fingerprint: "0".repeat(64) },
      },
      testExecutor,
    ),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await context.delivery.completePlatformRecovery(
    intent.id,
    proof,
    testExecutor,
  );
  const settled = await context.delivery.detail(deployment.id);
  expect(settled.deployment).toMatchObject({
    status: "failed",
    recoveryRequired: false,
  });
  expect(settled.environment).toMatchObject({
    activeDeploymentId: null,
    acceptedDeploymentId: null,
  });
  expect(await db.platformLock.count()).toBe(0);
});

test("another stack's failed apply must still converge forward", async () => {
  const { deployment } = await quarantineFailedStackApply(context, "anthropic");
  await acceptTemporalWorker(context, 101);
  const detail = await context.delivery.detail(deployment.id);
  const intent = await context.delivery.requestPlatformRecovery(
    deployment.id,
    {
      requestId: "stack/recovery/forward",
      reason: "Inspect the partial apply of another reviewed stack",
      expectedEnvironmentGeneration: detail.environment.generation,
    },
    testOperator,
  );
  const recovery = await context.delivery.platformRecovery(
    intent.id,
    testOperator,
  );
  expect(Object.keys(recovery.expectedSettlements)).toEqual([
    "desired",
    "quiescent",
  ]);
});

test("a finished failed apply settles quiet, releasing both locks without acceptance", async () => {
  const db = context.cluster.database;
  const { deployment, original, applyJob } = await quarantineFailedStackApply(
    context,
    "anthropic",
  );
  await acceptTemporalWorker(context, 101);
  const detail = await context.delivery.detail(deployment.id);
  const intent = await context.delivery.requestPlatformRecovery(
    deployment.id,
    {
      requestId: "stack/recovery/quiet",
      reason: "Release the stack once its apply Job is finished",
      expectedEnvironmentGeneration: detail.environment.generation,
    },
    testOperator,
  );
  const policy = context.delivery.policy;
  context.delivery.policy = {
    ...policy,
    selfHealEnabled: () => Promise.resolve(false),
  };
  const off = await context.delivery.platformRecovery(intent.id, testOperator);
  expect(off.expectedSettlements.quiescent).toBeUndefined();
  context.delivery.policy = policy;
  const recovery = await context.delivery.platformRecovery(
    intent.id,
    testOperator,
  );
  const fingerprint = recovery.expectedSettlements.quiescent;
  if (fingerprint === undefined) throw new Error("Expected a quiet target");
  const planned = {
    ...original.receipt.nativeJob,
    status: "Complete" as const,
    podsAbsent: true,
  };
  const proof = {
    expectedEnvironmentGeneration:
      recovery.intent.expectedEnvironmentGeneration,
    snapshotFingerprint: recovery.intent.snapshotFingerprint,
    observedAt: new Date().toISOString(),
    sourceWorkflow: {
      workflowId: `delivery/${deployment.id}`,
      status: "FAILED" as const,
    },
    nativeJobs: [
      planned,
      { ...applyJob, status: "Failed" as const, podsAbsent: true },
    ],
    settlement: { state: "quiescent" as const, fingerprint },
    proofSummary: "Every native Job of the failed apply is finished",
  };
  // The apply Job itself must have been seen finished.
  await expect(
    context.delivery.completePlatformRecovery(
      intent.id,
      { ...proof, nativeJobs: [planned] },
      testExecutor,
    ),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect(await db.platformLock.count()).toBe(1);
  await context.delivery.completePlatformRecovery(
    intent.id,
    proof,
    testExecutor,
  );
  const settled = await context.delivery.detail(deployment.id);
  expect(settled.deployment).toMatchObject({
    status: "failed",
    recoveryRequired: false,
  });
  expect(await db.platformLock.count()).toBe(0);
  expect(await db.targetLock.count()).toBe(0);
});
