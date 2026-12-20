import { expect, test } from "vitest";
import { useDeliveryFixture } from "#testing/delivery-fixture.ts";
import { testExecutor, testOperator } from "#testing/seed.ts";
import {
  requestStackDeployment,
  savedStackPlan,
  stackPlanJob,
  startStackPlan,
} from "#testing/tofu-stack-fixture.ts";

const context = useDeliveryFixture();

async function quarantineCanceledPlan(approved = false) {
  const { deployment, buildId } = await requestStackDeployment(context, {
    stack: "anthropic",
  });
  const executor = {
    workflowId: `delivery/${deployment.id}`,
    workflowRunId: crypto.randomUUID(),
  };
  await startStackPlan(context, deployment.id, executor);
  const original = savedStackPlan(deployment.id, buildId, "anthropic");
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
        reason: "Approval before the executor was canceled",
      },
      testOperator,
    );
  await context.delivery.cancel(deployment.id, testOperator);
  await context.delivery.finish(
    deployment.id,
    {
      status: "canceled",
      message: "Executor canceled with its saved plan",
      recoveryRequired: true,
      evidence: [],
      executor,
    },
    testExecutor,
  );
  const detail = await context.delivery.detail(deployment.id);
  const intent = await context.delivery.requestRecoveryIntent(
    deployment.id,
    {
      requestId: "stack/recovery/canceled-plan",
      reason: "Independently read the backend state after cancellation",
      expectedGeneration: detail.environment.generation,
    },
    testOperator,
  );
  return { deployment, executor, original, intent };
}

test.each(["unchanged", "changed", "expired"] as const)(
  "settles a canceled unapproved plan only with a fresh exact proof (%s)",
  async (observation) => {
    const { deployment, original, executor, intent } =
      await quarantineCanceledPlan();
    const recovery = await context.delivery.platformRecovery(
      intent.id,
      testOperator,
    );
    const candidate = recovery.canceledPlan;
    expect(candidate).toMatchObject({
      planDigest: original.receipt.planDigest,
      state: original.receipt.state,
    });
    if (candidate === undefined) throw new Error("Expected a canceled plan");
    expect(Object.keys(recovery.expectedSettlements)).toEqual(["desired"]);
    const nativeJob = {
      ...stackPlanJob,
      name: `delivery-${"8".repeat(40)}`,
      uid: crypto.randomUUID(),
      requestId: intent.id,
    };
    await context.delivery.recordPlatformRecoveryNative(
      intent.id,
      { action: "plan", receipt: nativeJob },
      testExecutor,
    );
    const { deploymentId: _deploymentId, ...fields } = original.receipt;
    await context.delivery.recordPlatformRecoveryPlan(
      intent.id,
      {
        receipt: {
          ...fields,
          ...(observation === "changed"
            ? { state: { ...fields.state, serial: fields.state.serial + 1 } }
            : {}),
          ...(observation === "expired"
            ? { createdAt: new Date(Date.now() - 61_000).toISOString() }
            : {}),
          schema: "delivery-tofu-recovery-plan/v1",
          recoveryIntentId: intent.id,
          nativeJob,
        },
        encryptedPlan: original.encryptedPlan,
      },
      testExecutor,
    );
    const saved = await context.delivery.platformRecovery(
      intent.id,
      testOperator,
    );
    if (saved.intent.planFingerprint === null)
      throw new Error("Expected the exact recorded recovery plan");
    const detail = await context.delivery.detail(deployment.id);
    expect(detail.platformRecoveries).toContainEqual(
      expect.objectContaining({
        id: intent.id,
        planReceipt: null,
        planFingerprint: null,
      }),
    );
    await expect(
      context.delivery.approvePlatformRecoveryPlan(
        intent.id,
        {
          decision: "approved",
          planFingerprint: saved.intent.planFingerprint,
          reason: "This proof cannot acquire apply authority",
        },
        testOperator,
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      context.delivery.recordPlatformRecoveryNative(
        intent.id,
        {
          action: "apply",
          receipt: { ...nativeJob, name: `delivery-${"1".repeat(40)}` },
        },
        testExecutor,
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    const proof = {
      expectedEnvironmentGeneration: intent.expectedGeneration,
      snapshotFingerprint: recovery.intent.snapshotFingerprint,
      observedAt: new Date().toISOString(),
      sourceWorkflow: {
        workflowId: executor.workflowId,
        runId: executor.workflowRunId,
        status: "FAILED" as const,
      },
      nativeJobs: [original.receipt.nativeJob, nativeJob].map((job) => ({
        ...job,
        status: "Complete" as const,
        podsAbsent: false,
      })),
      settlement: {
        state: "canceledPlan" as const,
        fingerprint: candidate.fingerprint,
        observedTofuState: original.receipt.state,
      },
      proofSummary: "Independent recovery plan at the original backend state",
    };
    if (observation !== "unchanged") {
      await expect(
        context.delivery.completePlatformRecovery(
          intent.id,
          proof,
          testExecutor,
        ),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      const quarantined = await context.delivery.detail(deployment.id);
      expect(quarantined.deployment.recoveryRequired).toBe(true);
      return;
    }
    for (const badProof of [
      {
        ...proof,
        sourceWorkflow: { ...proof.sourceWorkflow, runId: crypto.randomUUID() },
      },
      {
        ...proof,
        settlement: {
          ...proof.settlement,
          observedTofuState: { ...original.receipt.state, serial: 9 },
        },
      },
      {
        ...proof,
        nativeJobs: proof.nativeJobs.map((job) =>
          job.uid === nativeJob.uid
            ? { ...job, status: "Failed" as const }
            : job,
        ),
      },
      {
        ...proof,
        nativeJobs: [
          ...proof.nativeJobs,
          { ...proof.nativeJobs[0]!, uid: crypto.randomUUID() },
        ],
      },
    ]) {
      await expect(
        context.delivery.completePlatformRecovery(
          intent.id,
          badProof,
          testExecutor,
        ),
      ).rejects.toMatchObject({ code: "CONFLICT" });
    }
    const quarantined = await context.delivery.detail(deployment.id);
    expect(quarantined.deployment.recoveryRequired).toBe(true);
    const settled = await context.delivery.completePlatformRecovery(
      intent.id,
      proof,
      testExecutor,
    );
    expect(settled.status).toBe("succeeded");
    expect(await context.delivery.detail(deployment.id)).toMatchObject({
      deployment: { status: "canceled", recoveryRequired: false },
      environment: { activeDeploymentId: null, acceptedDeploymentId: null },
    });
  },
);

test("a saved plan approved before cancellation never receives pre-apply settlement authority", async () => {
  const { intent } = await quarantineCanceledPlan(true);
  const recovery = await context.delivery.platformRecovery(
    intent.id,
    testOperator,
  );
  expect(recovery.canceledPlan).toBeUndefined();
  expect(Object.keys(recovery.expectedSettlements)).toEqual(["desired"]);
});
