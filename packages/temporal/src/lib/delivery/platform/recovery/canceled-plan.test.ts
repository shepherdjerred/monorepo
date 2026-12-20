import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PlatformRecoveryContextSchema,
  RecordPlatformRecoveryPlanSchema,
  TofuPlanReceiptSchema,
  type CompletePlatformRecovery,
} from "@shepherdjerred/delivery/contract";
import {
  V1JobCondition,
  V1JobStatus,
  V1ObjectMeta,
} from "@kubernetes/client-node";
import { model } from "#lib/k8s-model.ts";
import { deliveryJobManifest } from "#lib/delivery/job-manifest.ts";
import { detail, timestamp } from "#lib/delivery/model/testing.ts";
import { requireModelRecipe } from "#lib/delivery/model/recipe.ts";
import {
  modelApplyInput,
  modelPlanInput,
  modelTofuJobRequest,
} from "#lib/delivery/model/tofu.ts";
import {
  savedTofuPlan,
  tofuArchive,
  tofuRecipe,
} from "#lib/delivery/model/tofu-testing.ts";
import type { DeliveryJobRequest } from "#shared/delivery-job.ts";

const api = vi.hoisted(() => {
  const requests: { route: string; body: unknown }[] = [];
  return { requests, responses: new Map<string, unknown>() };
});
vi.mock("#lib/delivery/client.ts", () => ({
  deliveryRequest: (
    route: string,
    schema: { parse: (raw: unknown) => unknown },
    body?: unknown,
  ) => {
    if (body !== undefined) api.requests.push({ route, body });
    return Promise.resolve(schema.parse(api.responses.get(route)));
  },
}));

const { provePlatformNativeJobs } = await import("./native-proof.ts");
const { executePlatformRecoveryAction } = await import("./execute.ts");
const { recoveryExecutionJob } = await import("./request.ts");

afterEach(() => {
  api.requests.splice(0);
  api.responses.clear();
});

const base = "platform-recovery/recovery%2F1";
const runId = "11111111-1111-4111-8111-111111111111";
const planUid = "22222222-2222-4222-8222-222222222222";
const readerUid = "33333333-3333-4333-8333-333333333333";
const applyUid = "44444444-4444-4444-8444-444444444444";
const approvalWaitFailure = {
  workflowId: "delivery/deployment/1",
  runId,
  historySha256: "b".repeat(64),
  scheduledEventId: "7264",
  failedEventId: "7266",
  closedEventId: "7276",
  requestId: "3ca12bfc-3f53-47f7-a12f-cb88ca99d17f",
};
const executionSource = {
  artifactId: "image/artifact/1",
  buildId: "build/executor",
  sourceRevision: "e".repeat(40),
  imageDigest: `sha256:${"f".repeat(64)}`,
  acceptedDeploymentId: "deployment/executor",
};

function nativeJob(request: DeliveryJobRequest, uid: string) {
  const manifest = deliveryJobManifest(request);
  const receipt = TofuPlanReceiptSchema.shape.nativeJob.parse({
    namespace: manifest.metadata?.namespace,
    name: manifest.metadata?.name,
    uid,
    requestId: request.deploymentId,
    specFingerprint:
      manifest.metadata?.annotations?.[
        "delivery.shepherdjerred.com/fingerprint"
      ],
  });
  manifest.metadata = structuredClone(manifest.metadata) ?? new V1ObjectMeta();
  manifest.metadata.uid = uid;
  manifest.status = model(V1JobStatus, {
    active: 0,
    conditions: [model(V1JobCondition, { type: "Complete", status: "True" })],
  });
  return { manifest, receipt };
}

function canceledPlanFixture(failedApproval = false) {
  const value = detail(
    failedApproval
      ? {
          ...tofuRecipe,
          stack: "discord",
          steps: tofuRecipe.steps.map((step) => ({
            ...step,
            instance: "stack:discord",
          })),
        }
      : tofuRecipe,
    tofuArchive,
    [
      { key: "step-plan", status: "succeeded" },
      ...(failedApproval
        ? [{ key: "step-approve", status: "running" as const }]
        : []),
    ],
  );
  const recipe = requireModelRecipe(value);
  if (recipe.kind !== "tofu") throw new Error("Expected a tofu recipe");
  const plan = nativeJob(
    modelTofuJobRequest(value, {
      recipe,
      key: "step-plan",
      kind: "tofu-plan",
      jobInput: modelPlanInput(value, recipe),
    }),
    planUid,
  );
  const saved = {
    ...savedTofuPlan,
    receipt: {
      ...savedTofuPlan.receipt,
      nativeJob: plan.receipt,
      ...(failedApproval ? { stack: "discord" as const } : {}),
    },
  };
  const apply = nativeJob(
    modelTofuJobRequest(value, {
      recipe,
      key: "step-apply",
      kind: "tofu-apply",
      jobInput: modelApplyInput(value, recipe, saved.receipt),
    }),
    applyUid,
  );
  const candidate = {
    fingerprint: "c".repeat(64),
    planDigest: saved.receipt.planDigest,
    state: saved.receipt.state,
  };
  const context = PlatformRecoveryContextSchema.parse({
    intent: {
      id: "recovery/1",
      deploymentId: value.deployment.id,
      requestedBy: "operator",
      reason: "Independently inspect the canceled saved plan",
      expectedEnvironmentGeneration: 1,
      snapshotFingerprint: "a".repeat(64),
      status: "pending",
      workflowId: "delivery-platform-recovery/recovery/1",
      submittedAt: null,
      message: null,
      createdAt: timestamp,
      finishedAt: null,
      ...(failedApproval ? { executionSource } : {}),
    },
    deployment: {
      ...value,
      deployment: {
        ...value.deployment,
        status: failedApproval ? "failed" : "canceled",
        workflowRunId: runId,
      },
      stages: value.stages.map((stage) =>
        stage.key === "step-plan"
          ? {
              ...stage,
              operationId: plan.receipt.name,
              message: JSON.stringify(plan.receipt),
            }
          : stage,
      ),
    },
    priorDeployment: null,
    recoveryHistory: [],
    expectedSettlements: { desired: "b".repeat(64) },
    ...(failedApproval
      ? { failedApprovalPlan: candidate }
      : { canceledPlan: candidate }),
  });
  const request = recoveryExecutionJob(context, {
    intent: context.intent,
    action: "plan",
    attempt: 1,
  });
  const stateReader = nativeJob(request, readerUid);
  const observation = RecordPlatformRecoveryPlanSchema.parse({
    receipt: {
      schema: "delivery-tofu-recovery-plan/v1",
      recoveryIntentId: context.intent.id,
      stack: saved.receipt.stack,
      sourceBuildId: saved.receipt.sourceBuildId,
      sourceRevision: saved.receipt.sourceRevision,
      nativeJob: stateReader.receipt,
      changes: saved.receipt.changes,
      createdAt: saved.receipt.createdAt,
      expiresAt: saved.receipt.expiresAt,
      planDigest: saved.receipt.planDigest,
      state: saved.receipt.state,
    },
    encryptedPlan: saved.encryptedPlan,
    ...(failedApproval ? { approvalWaitFailure } : {}),
  });
  api.responses.set(base, context);
  api.responses.set("platform/plans/deployment%2F1", saved);
  const jobs = new Map([[plan.receipt.name, plan.manifest]]);
  const runJob = vi.fn(
    async (
      actual: DeliveryJobRequest,
      onReceipt?: (receipt: typeof stateReader.receipt) => Promise<void>,
    ) => {
      expect(actual).toEqual(request);
      jobs.set(stateReader.receipt.name, stateReader.manifest);
      await onReceipt?.(stateReader.receipt);
      context.intent.nativeReceipts = [
        { action: "plan", receipt: stateReader.receipt },
      ];
      context.intent.planReceipt = observation.receipt;
      if (observation.approvalWaitFailure !== undefined)
        context.intent.approvalWaitFailure = observation.approvalWaitFailure;
      return observation;
    },
  );
  const closedWorkflow = vi.fn(
    async (
      id: string,
      requestedRunId?: string,
    ): Promise<CompletePlatformRecovery["sourceWorkflow"]> => {
      expect(requestedRunId).toBe(runId);
      return {
        workflowId: `delivery/${id}`,
        runId,
        status: failedApproval ? "FAILED" : "CANCELED",
      };
    },
  );
  const reader = {
    job: async (name: string) => {
      const job = jobs.get(name);
      if (job === undefined)
        throw Object.assign(new Error("absent"), { code: 404 });
      return job;
    },
    pods: async () => [],
  };
  return {
    context,
    observation,
    plan,
    apply,
    jobs,
    stateReader,
    request,
    runJob,
    closedWorkflow,
    effects: {
      runJob,
      closedWorkflow,
      nativeJobs: async (current: typeof context) =>
        await provePlatformNativeJobs(current, reader),
    },
  };
}

describe("pre-approval canceled model OpenTofu recovery", () => {
  it("uses only the archived read-only plan to settle exact, unchanged remote state", async () => {
    const fixture = canceledPlanFixture();
    expect(
      await executePlatformRecoveryAction(
        "recovery/1",
        "inspect",
        fixture.effects,
      ),
    ).toEqual({
      status: "settled",
      originalDeploymentResult: "unchanged",
    });
    expect(fixture.closedWorkflow).toHaveBeenCalledTimes(2);
    expect(api.requests.map(({ route }) => route)).toEqual([
      `${base}/native`,
      `${base}/plan`,
      `${base}/complete`,
    ]);
    expect(api.requests.at(-1)?.body).toMatchObject({
      sourceWorkflow: { workflowId: "delivery/deployment/1", runId },
      settlement: {
        state: "canceledPlan",
        fingerprint: "c".repeat(64),
        observedTofuState: fixture.observation.receipt.state,
      },
      nativeJobs: [
        { uid: planUid, status: "Complete" },
        { uid: readerUid, status: "Complete" },
      ],
    });
  });

  it.each(["plan", "apply"] as const)(
    "refuses an operator %s action",
    async (action) => {
      const fixture = canceledPlanFixture();
      await expect(
        executePlatformRecoveryAction("recovery/1", action, fixture.effects),
      ).rejects.toThrow("only support independent inspection");
      expect(fixture.runJob).not.toHaveBeenCalled();
    },
  );

  it.each([
    { lineage: "different", serial: 4 },
    { lineage: "lineage-1", serial: 5 },
  ])("leaves changed state quarantined (%j)", async (state) => {
    const fixture = canceledPlanFixture();
    fixture.observation.receipt.state = state;
    await expect(
      executePlatformRecoveryAction("recovery/1", "inspect", fixture.effects),
    ).rejects.toThrow("lineage or serial changed");
    expect(api.requests.map(({ route }) => route)).toEqual([`${base}/native`]);
  });

  it("refuses a missing original plan Job or even a terminal apply Job", async () => {
    const fixture = canceledPlanFixture();
    fixture.jobs.delete(fixture.plan.receipt.name);
    const inspect = async () =>
      await executePlatformRecoveryAction(
        "recovery/1",
        "inspect",
        fixture.effects,
      );
    await expect(inspect()).rejects.toThrow("exact completed native Job");
    fixture.jobs.set(fixture.plan.receipt.name, fixture.plan.manifest);
    fixture.jobs.set(fixture.apply.receipt.name, fixture.apply.manifest);
    await expect(inspect()).rejects.toThrow("observed apply Job");
    expect(fixture.runJob).not.toHaveBeenCalled();
  });

  it("refuses to settle if the exact fresh state reader did not complete", async () => {
    const fixture = canceledPlanFixture();
    fixture.stateReader.manifest.status = model(V1JobStatus, {
      active: 0,
      conditions: [model(V1JobCondition, { type: "Failed", status: "True" })],
    });
    await expect(
      executePlatformRecoveryAction("recovery/1", "inspect", fixture.effects),
    ).rejects.toThrow("Remote state receipt lacks");
    expect(api.requests.some(({ route }) => route.endsWith("/complete"))).toBe(
      false,
    );
  });

  it("requires proof of the recorded Workflow run before starting the state reader", async () => {
    const fixture = canceledPlanFixture();
    fixture.closedWorkflow.mockResolvedValueOnce({
      workflowId: "delivery/deployment/1",
      runId: readerUid,
      status: "CANCELED",
    });
    await expect(
      executePlatformRecoveryAction("recovery/1", "inspect", fixture.effects),
    ).rejects.toThrow("exact source Workflow run");
    expect(fixture.runJob).not.toHaveBeenCalled();
  });

  it("rejects a stale remote observation even if the saved plan has yet to expire", async () => {
    const fixture = canceledPlanFixture();
    fixture.observation.receipt.createdAt = new Date(
      Date.now() - 61_000,
    ).toISOString();
    await expect(
      executePlatformRecoveryAction("recovery/1", "inspect", fixture.effects),
    ).rejects.toThrow("inspection expired");
    expect(api.requests.map(({ route }) => route)).toEqual([`${base}/native`]);
  });
});

describe("failed approval-wait Discord recovery", () => {
  it("pins the read-only executor while preserving the original archive and native receipt", async () => {
    const fixture = canceledPlanFixture(true);
    const readFailure = vi.fn(async () => approvalWaitFailure);
    const verifyExecutorSource = vi.fn().mockResolvedValue(undefined);
    const { executionSource: _pin, ...historicalIntent } =
      fixture.context.intent;
    const historical = recoveryExecutionJob(fixture.context, {
      intent: historicalIntent,
      action: "plan",
      attempt: 1,
    });
    expect(fixture.request).toEqual({
      ...historical,
      sourceRevision: executionSource.sourceRevision,
    });
    expect(historical.sourceRevision).toBe(
      fixture.observation.receipt.sourceRevision,
    );
    expect(
      await executePlatformRecoveryAction("recovery/1", "inspect", {
        ...fixture.effects,
        approvalWaitFailure: readFailure,
        verifyExecutorSource,
      }),
    ).toEqual({ status: "settled", originalDeploymentResult: "unchanged" });
    expect(verifyExecutorSource).toHaveBeenCalledWith(
      executionSource.sourceRevision,
    );
    expect(readFailure).toHaveBeenCalledTimes(2);
    expect(api.requests.map(({ route }) => route)).toEqual([
      `${base}/native`,
      `${base}/plan`,
      `${base}/complete`,
    ]);
    expect(api.requests.at(-1)?.body).toMatchObject({
      sourceWorkflow: { status: "FAILED", runId },
      nativeJobs: [
        { uid: planUid, status: "Complete" },
        { uid: readerUid, status: "Complete" },
      ],
      settlement: {
        state: "failedApprovalPlan",
        fingerprint: "c".repeat(64),
        observedTofuState: fixture.observation.receipt.state,
        approvalWaitFailure,
      },
    });
  });

  it("refuses apply, an unqualified executor, and changed native failure proof", async () => {
    const fixture = canceledPlanFixture(true);
    const readFailure = vi.fn(async () => approvalWaitFailure);
    await expect(
      executePlatformRecoveryAction("recovery/1", "apply", fixture.effects),
    ).rejects.toThrow("only support independent inspection");
    await expect(
      executePlatformRecoveryAction("recovery/1", "inspect", fixture.effects),
    ).rejects.toThrow("pinned operator checkout");
    expect(fixture.runJob).not.toHaveBeenCalled();
    readFailure
      .mockResolvedValueOnce(approvalWaitFailure)
      .mockResolvedValueOnce({
        ...approvalWaitFailure,
        historySha256: "0".repeat(64),
      });
    await expect(
      executePlatformRecoveryAction("recovery/1", "inspect", {
        ...fixture.effects,
        approvalWaitFailure: readFailure,
        verifyExecutorSource: vi.fn().mockResolvedValue(undefined),
      }),
    ).rejects.toThrow("changed during inspection");
    expect(api.requests.some(({ route }) => route.endsWith("/complete"))).toBe(
      false,
    );
  });
});
