import { expect, test } from "vitest";
import { useDeliveryFixture } from "#testing/delivery-fixture.ts";
import { testExecutor, testOperator } from "#testing/seed.ts";
import {
  acceptTemporalWorker,
  quarantineSavedStackPlan,
  stackPlanJob,
} from "#testing/tofu-stack-fixture.ts";
import type { CompletePlatformRecovery } from "#shared/contract.ts";

const context = useDeliveryFixture();
async function recoveryRequest(deploymentId: string) {
  const { environment } = await context.delivery.detail(deploymentId);
  return {
    requestId: "stack/recovery/failed-approval",
    reason:
      "Prove the exact failed approval wait and unchanged native state independently",
    expectedEnvironmentGeneration: environment.generation,
  };
}

test("the failed approval wait requires explicit mode and qualified accepted worker provenance", async () => {
  const { deployment } = await quarantineSavedStackPlan(
    context,
    "failed",
    false,
    "discord",
  );
  const request = await recoveryRequest(deployment.id);
  await expect(
    context.delivery.requestPlatformRecovery(
      deployment.id,
      request,
      testOperator,
    ),
  ).rejects.toThrow("fixed-checkout operator");
  await expect(
    context.delivery.requestPlatformRecovery(
      deployment.id,
      { ...request, failedApprovalProof: true },
      testOperator,
    ),
  ).rejects.toThrow("accepted Temporal worker executor");
  const pending = await context.delivery.pendingPlatformRecovery(testExecutor);
  expect(pending.intents).toEqual([]);
});

test("a previously approved plan cannot enter failed approval proof mode", async () => {
  const { deployment } = await quarantineSavedStackPlan(
    context,
    "failed",
    true,
    "discord",
  );
  const request = await recoveryRequest(deployment.id);
  await expect(
    context.delivery.requestPlatformRecovery(
      deployment.id,
      { ...request, failedApprovalProof: true },
      testOperator,
    ),
  ).rejects.toThrow("No unapproved saved plan");
});

test("another reviewed stack keeps its existing recovery path", async () => {
  const { deployment } = await quarantineSavedStackPlan(context, "failed");
  const request = await recoveryRequest(deployment.id);
  await expect(
    context.delivery.requestPlatformRecovery(
      deployment.id,
      {
        ...request,
        failedApprovalProof: true,
      },
      testOperator,
    ),
  ).rejects.toThrow("No unapproved saved plan");
  const jobExecutor = await acceptTemporalWorker(context, 101);
  const intent = await context.delivery.requestPlatformRecovery(
    deployment.id,
    request,
    testOperator,
  );
  expect(intent.executionSource).toBeUndefined();
  expect(intent.jobExecutor).toEqual(jobExecutor);
  const pending = await context.delivery.pendingPlatformRecovery(testExecutor);
  expect(pending.intents.map(({ id }) => id)).toContain(intent.id);
});

test("operator evidence pins its executor and releases only the exact failed approval hold", async () => {
  const { deployment, executor, original } = await quarantineSavedStackPlan(
    context,
    "failed",
    false,
    "discord",
  );
  const source = await acceptTemporalWorker(context, 101);
  const request = await recoveryRequest(deployment.id);
  const intent = await context.delivery.requestPlatformRecovery(
    deployment.id,
    { ...request, failedApprovalProof: true },
    testOperator,
  );
  expect(intent.executionSource).toEqual(source);
  const pending = await context.delivery.pendingPlatformRecovery(testExecutor);
  expect(pending.intents).toEqual([]);
  await expect(
    context.delivery.submittedPlatformRecovery(
      intent.id,
      intent.workflowId,
      testExecutor,
    ),
  ).rejects.toThrow("immutable pending Workflow");
  await acceptTemporalWorker(context, 102);
  const outcome = await context.delivery.platformRecovery(
    intent.id,
    testOperator,
  );
  expect(outcome.intent.executionSource).toEqual(source);
  const candidate = outcome.failedApprovalPlan;
  if (candidate === undefined)
    throw new Error("Expected failed approval proof candidate");

  const nativeJob = {
    ...stackPlanJob,
    name: `delivery-${"8".repeat(40)}`,
    uid: crypto.randomUUID(),
    requestId: intent.id,
  };
  await expect(
    context.delivery.recordPlatformRecoveryNative(
      intent.id,
      { action: "apply", receipt: nativeJob },
      testExecutor,
    ),
  ).rejects.toThrow("only its proof plan");
  await context.delivery.recordPlatformRecoveryNative(
    intent.id,
    { action: "plan", receipt: nativeJob },
    testExecutor,
  );
  const approvalWaitFailure = {
    workflowId: executor.workflowId,
    runId: executor.workflowRunId,
    historySha256: "b".repeat(64),
    scheduledEventId: "7264",
    failedEventId: "7266",
    closedEventId: "7276",
    requestId: crypto.randomUUID(),
  };
  const { deploymentId: _id, ...fields } = original.receipt;
  const record = {
    receipt: {
      ...fields,
      schema: "delivery-tofu-recovery-plan/v1" as const,
      recoveryIntentId: intent.id,
      nativeJob,
    },
    encryptedPlan: original.encryptedPlan,
  };
  await expect(
    context.delivery.recordPlatformRecoveryPlan(
      intent.id,
      record,
      testExecutor,
    ),
  ).rejects.toThrow("exact failed approval run");
  await expect(
    context.delivery.recordPlatformRecoveryPlan(
      intent.id,
      {
        ...record,
        receipt: {
          ...record.receipt,
          state: { ...record.receipt.state, serial: 55 },
        },
        approvalWaitFailure,
      },
      testExecutor,
    ),
  ).rejects.toThrow("unchanged state");
  await context.delivery.recordPlatformRecoveryPlan(
    intent.id,
    { ...record, approvalWaitFailure },
    testExecutor,
  );
  const saved = await context.delivery.platformRecovery(
    intent.id,
    testOperator,
  );
  expect(saved.intent.approvalWaitFailure).toEqual(approvalWaitFailure);
  expect(saved.intent.planReceipt?.sourceRevision).toEqual(
    original.receipt.sourceRevision,
  );
  if (saved.intent.planFingerprint === null)
    throw new Error("Expected proof fingerprint");
  await expect(
    context.delivery.approvePlatformRecoveryPlan(
      intent.id,
      {
        planFingerprint: saved.intent.planFingerprint,
        decision: "approved",
        reason: "This exact proof cannot become an apply plan",
      },
      testOperator,
    ),
  ).rejects.toThrow("cannot be approved for apply");

  const proof: CompletePlatformRecovery = {
    expectedEnvironmentGeneration: saved.intent.expectedEnvironmentGeneration,
    snapshotFingerprint: saved.intent.snapshotFingerprint,
    observedAt: new Date().toISOString(),
    nativeJobs: [original.receipt.nativeJob, nativeJob].map((job) => ({
      ...job,
      status: "Complete",
      podsAbsent: true,
    })),
    sourceWorkflow: {
      workflowId: executor.workflowId,
      runId: executor.workflowRunId,
      status: "FAILED",
    },
    settlement: {
      state: "failedApprovalPlan",
      fingerprint: candidate.fingerprint,
      observedTofuState: original.receipt.state,
      approvalWaitFailure,
    },
    proofSummary:
      "Independent observation of exact failed approval wait and unchanged state",
  };
  await expect(
    context.delivery.admitPlatformRecoveryApply(
      intent.id,
      {
        expectedEnvironmentGeneration: proof.expectedEnvironmentGeneration,
        snapshotFingerprint: proof.snapshotFingerprint,
        observedAt: proof.observedAt,
        sourceWorkflow: proof.sourceWorkflow,
        nativeJobs: proof.nativeJobs,
        planFingerprint: saved.intent.planFingerprint,
      },
      testExecutor,
    ),
  ).rejects.toThrow("cannot authorize apply");
  await expect(
    context.delivery.completePlatformRecovery(
      intent.id,
      {
        ...proof,
        sourceWorkflow: { ...proof.sourceWorkflow, status: "CANCELED" },
      },
      testExecutor,
    ),
  ).rejects.toThrow("exact closed run");
  await context.delivery.completePlatformRecovery(
    intent.id,
    proof,
    testExecutor,
  );
  const final = await context.delivery.detail(deployment.id);
  expect(final.deployment).toMatchObject({
    status: "failed",
    recoveryRequired: false,
  });
  expect(final.environment).toMatchObject({
    activeDeploymentId: null,
    acceptedDeploymentId: null,
  });
});
