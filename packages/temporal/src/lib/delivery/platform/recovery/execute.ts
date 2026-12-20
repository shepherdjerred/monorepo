import { z } from "zod";
import {
  CompletePlatformRecoverySchema,
  PlatformRecoveryContextSchema,
  RecordPlatformRecoveryPlanSchema,
  type CompletePlatformRecovery,
  type PlatformRecoveryContext,
  type RecordPlatformRecoveryPlan,
} from "@shepherdjerred/delivery/contract";
import { canonicalJson } from "homelab/scripts/canonical-json.ts";
import { deliveryRequest } from "#lib/delivery/client.ts";
import type { runDeliveryJob } from "#lib/delivery/job.ts";
import { modelRecipe } from "#lib/delivery/model/recipe.ts";
import type { DeliveryJobReceipt } from "#shared/delivery-job.ts";
import {
  isUnappliedModelTofuDeployment,
  matchesCompletedPlatformJob,
  recoveryExecutionJob,
  type RecoveryAction,
} from "./request.ts";

const Inspection = z.strictObject({
  state: z.enum(["desired", "prior", "readonly", "original"]),
  observedAt: z.iso.datetime(),
  proofSummary: z.string().min(20).max(4000),
});
export type PlatformRecoveryExecutor = {
  runJob: typeof runDeliveryJob;
  closedWorkflow: (
    id: string,
    runId?: string,
  ) => Promise<CompletePlatformRecovery["sourceWorkflow"]>;
  nativeJobs: (
    context: PlatformRecoveryContext,
  ) => Promise<CompletePlatformRecovery["nativeJobs"]>;
};

async function settleUnappliedModelTofu(
  base: string,
  action: RecoveryAction,
  context: PlatformRecoveryContext,
  effects: PlatformRecoveryExecutor,
) {
  if (action !== "inspect")
    throw new Error(
      "Read-only plan failures cannot authorize recovery mutations",
    );
  const sourceWorkflow = await effects.closedWorkflow(
    context.deployment.deployment.id,
  );
  const nativeJobs = await effects.nativeJobs(context);
  const current = await deliveryRequest(base, PlatformRecoveryContextSchema);
  const fingerprint = current.expectedSettlements.readonly;
  if (
    fingerprint === undefined ||
    !isUnappliedModelTofuDeployment(current.deployment)
  )
    throw new Error(
      "No immutable settlement fingerprint exists for the observed target",
    );
  const recipe = modelRecipe(current.deployment);
  const stack = recipe?.kind === "tofu" ? recipe.stack : "tofu";
  const proof = CompletePlatformRecoverySchema.parse({
    expectedEnvironmentGeneration: current.intent.expectedEnvironmentGeneration,
    snapshotFingerprint: current.intent.snapshotFingerprint,
    observedAt: new Date().toISOString(),
    sourceWorkflow,
    nativeJobs,
    settlement: { state: "readonly", fingerprint },
    proofSummary: `Pre-effect OpenTofu ${stack} settlement: closed source Workflow (${sourceWorkflow.status}), ${String(nativeJobs.length)} terminal native Job(s) proved, no saved plan and zero apply stages`,
  });
  await deliveryRequest(`${base}/complete`, z.unknown(), proof);
  return {
    status: "settled" as const,
    originalDeploymentResult: "unchanged" as const,
  };
}

async function runNativeRecovery(
  base: string,
  context: PlatformRecoveryContext,
  effects: PlatformRecoveryExecutor,
  execution: { action: RecoveryAction; runId?: string },
) {
  const { action, runId } = execution;
  const priorIndex =
    action === "inspect"
      ? -1
      : context.intent.nativeReceipts.findIndex(
          (entry) => entry.action === action,
        );
  const attempt =
    priorIndex < 0 ? context.intent.nativeReceipts.length + 1 : priorIndex + 1;
  const request = recoveryExecutionJob(context, {
    intent: context.intent,
    action,
    attempt,
  });
  const existing = context.intent.nativeReceipts[priorIndex]?.receipt;
  const workflow = await effects.closedWorkflow(
    context.deployment.deployment.id,
    runId,
  );
  if (runId !== undefined && workflow.runId !== runId)
    throw new Error(
      "Canceled plan's exact source Workflow run is not proved closed",
    );
  await effects.nativeJobs(
    priorIndex < 0
      ? context
      : {
          ...context,
          intent: {
            ...context.intent,
            nativeReceipts: context.intent.nativeReceipts.filter(
              (_, index) => index !== priorIndex,
            ),
          },
        },
  );
  let native: DeliveryJobReceipt | undefined;
  const result = await effects.runJob(
    request,
    async (receipt) => {
      native = receipt;
      await deliveryRequest(`${base}/native`, z.unknown(), { action, receipt });
    },
    existing === undefined
      ? undefined
      : { createIfAbsent: false, expectedReceipt: existing },
  );
  if (native === undefined)
    throw new Error("Recovery result has no durable native execution receipt");
  return { result, native };
}

async function recordRecoveryPlan(
  base: string,
  id: string,
  record: RecordPlatformRecoveryPlan,
  native: DeliveryJobReceipt,
) {
  if (
    record.receipt.recoveryIntentId !== id ||
    canonicalJson(record.receipt.nativeJob) !== canonicalJson(native)
  )
    throw new Error(
      "Recovery plan differs from its actual native producer identity",
    );
  await deliveryRequest(`${base}/plan`, z.unknown(), record);
  return record.receipt;
}

function requireFreshObservation(observedAt: string) {
  if (
    Date.now() - Date.parse(observedAt) > 60_000 ||
    Date.parse(observedAt) > Date.now() + 5000
  )
    throw new Error(
      "Recovery target inspection expired; repeat an independent inspection",
    );
}

/** The frozen Job's existing read-only plan action independently observes native state. */
async function settleCanceledModelTofu(
  base: string,
  action: RecoveryAction,
  context: PlatformRecoveryContext,
  effects: PlatformRecoveryExecutor,
) {
  if (action !== "inspect")
    throw new Error("Canceled saved plans only support independent inspection");
  const { id, workflowRunId } = context.deployment.deployment;
  const runId = z.uuid().parse(workflowRunId);
  const canceled = context.canceledPlan;
  if (
    canceled === undefined ||
    [context.intent, ...context.recoveryHistory].some((intent) =>
      intent.nativeReceipts.some((entry) => entry.action === "apply"),
    )
  )
    throw new Error("Canceled saved-plan inspection cannot exclude an apply");
  const { result, native } = await runNativeRecovery(base, context, effects, {
    action: "plan",
    runId,
  });
  const observation = RecordPlatformRecoveryPlanSchema.parse(result);
  requireFreshObservation(observation.receipt.createdAt);
  if (
    canonicalJson(observation.receipt.state) !== canonicalJson(canceled.state)
  )
    throw new Error(
      "OpenTofu lineage or serial changed since the canceled plan",
    );
  const saved = await recordRecoveryPlan(
    base,
    context.intent.id,
    observation,
    native,
  );
  const current = await deliveryRequest(base, PlatformRecoveryContextSchema);
  if (
    current.canceledPlan?.fingerprint !== canceled.fingerprint ||
    current.deployment.deployment.workflowRunId !== runId ||
    canonicalJson(current.intent.planReceipt) !== canonicalJson(saved)
  )
    throw new Error(
      "Canceled saved-plan recovery evidence changed during inspection",
    );
  const sourceWorkflow = await effects.closedWorkflow(id, runId);
  const nativeJobs = await effects.nativeJobs(current);
  if (
    !nativeJobs.some((job) => matchesCompletedPlatformJob(job, saved.nativeJob))
  )
    throw new Error(
      "Remote state receipt lacks its exact completed native Job",
    );
  if (sourceWorkflow.runId !== runId)
    throw new Error(
      "Canceled plan's exact source Workflow run is not proved closed",
    );
  requireFreshObservation(saved.createdAt);
  const proof = CompletePlatformRecoverySchema.parse({
    expectedEnvironmentGeneration: current.intent.expectedEnvironmentGeneration,
    snapshotFingerprint: current.intent.snapshotFingerprint,
    observedAt: saved.createdAt,
    sourceWorkflow,
    nativeJobs,
    settlement: {
      state: "canceledPlan",
      fingerprint: canceled.fingerprint,
      observedTofuState: saved.state,
    },
    proofSummary: `Independent read-only OpenTofu ${saved.stack} plan verified unchanged native lineage and serial ${String(saved.state.serial)} against the unapproved canceled plan`,
  });
  await deliveryRequest(`${base}/complete`, z.unknown(), proof);
  return {
    status: "settled" as const,
    originalDeploymentResult: "unchanged" as const,
  };
}

/** Activity and outage CLI use this same receipt, saved-plan and final independent CAS boundary. */
export async function executePlatformRecoveryAction(
  id: string,
  action: RecoveryAction,
  effects: PlatformRecoveryExecutor,
) {
  const base = `platform-recovery/${encodeURIComponent(id)}`;
  const context = await deliveryRequest(base, PlatformRecoveryContextSchema);
  if (context.intent.status !== "pending")
    throw new Error("Recovery intent is not pending");
  if (context.canceledPlan !== undefined)
    return await settleCanceledModelTofu(base, action, context, effects);
  if (
    context.expectedSettlements.readonly !== undefined &&
    isUnappliedModelTofuDeployment(context.deployment)
  )
    return await settleUnappliedModelTofu(base, action, context, effects);
  const { result, native } = await runNativeRecovery(base, context, effects, {
    action,
  });
  if (action === "plan") {
    const receipt = await recordRecoveryPlan(
      base,
      id,
      RecordPlatformRecoveryPlanSchema.parse(result),
      native,
    );
    return {
      status: "planned" as const,
      planDigest: receipt.planDigest,
    };
  }
  if (action === "apply")
    return { status: "applied-needs-inspection" as const };
  const observed = Inspection.parse(result);
  requireFreshObservation(observed.observedAt);
  const current = await deliveryRequest(base, PlatformRecoveryContextSchema);
  const fingerprint = current.expectedSettlements[observed.state];
  if (fingerprint === undefined)
    throw new Error(
      "No immutable settlement fingerprint exists for the observed target",
    );
  const sourceWorkflow = await effects.closedWorkflow(
    current.deployment.deployment.id,
  );
  const nativeJobs = await effects.nativeJobs(current);
  const proof = CompletePlatformRecoverySchema.parse({
    expectedEnvironmentGeneration: current.intent.expectedEnvironmentGeneration,
    snapshotFingerprint: current.intent.snapshotFingerprint,
    observedAt: observed.observedAt,
    sourceWorkflow,
    nativeJobs,
    settlement: { state: observed.state, fingerprint },
    proofSummary: observed.proofSummary,
  });
  await deliveryRequest(`${base}/complete`, z.unknown(), proof);
  return {
    status: "settled" as const,
    originalDeploymentResult: "unchanged" as const,
  };
}
