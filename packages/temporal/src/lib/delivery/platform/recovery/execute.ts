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
  requireFailedApprovalPlan,
  type ApprovalWaitFailure,
} from "./approval-wait.ts";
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
  approvalWaitFailure?: (
    id: string,
    runId: string,
  ) => Promise<ApprovalWaitFailure>;
  verifyExecutorSource?: (sourceRevision: string) => Promise<void>;
};

function nativeProofState(context: PlatformRecoveryContext) {
  return context.expectedSettlements.readonly !== undefined &&
    isUnappliedModelTofuDeployment(context.deployment)
    ? ("readonly" as const)
    : ("quiescent" as const);
}

/** Settles without a new native Job, from the closed Workflow and finished Jobs. */
async function settleFromNativeProof(
  base: string,
  action: RecoveryAction,
  context: PlatformRecoveryContext,
  effects: PlatformRecoveryExecutor,
) {
  const state = nativeProofState(context);
  if (action !== "inspect")
    throw new Error(
      "Read-only plan failures cannot authorize recovery mutations",
    );
  const sourceWorkflow = await effects.closedWorkflow(
    context.deployment.deployment.id,
  );
  const nativeJobs = await effects.nativeJobs(context);
  const current = await deliveryRequest(base, PlatformRecoveryContextSchema);
  const fingerprint = current.expectedSettlements[state];
  if (
    fingerprint === undefined ||
    (state === "readonly" &&
      !isUnappliedModelTofuDeployment(current.deployment))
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
    settlement: { state, fingerprint },
    proofSummary: `OpenTofu ${stack} ${state} settlement: closed source Workflow (${sourceWorkflow.status}), ${String(nativeJobs.length)} terminal native Job(s) proved, nothing inferred about what was applied`,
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
      "Original plan's exact source Workflow run is not proved closed",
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

async function beginFailedApprovalProof(
  context: PlatformRecoveryContext,
  effects: PlatformRecoveryExecutor,
) {
  if (context.failedApprovalPlan === undefined) return;
  const candidate = requireFailedApprovalPlan(context);
  const readFailure = effects.approvalWaitFailure;
  if (readFailure === undefined || effects.verifyExecutorSource === undefined)
    throw new Error(
      "Failed approval recovery requires the pinned operator checkout",
    );
  await effects.verifyExecutorSource(candidate.executionSource.sourceRevision);
  const read = async () =>
    await readFailure(candidate.deploymentId, candidate.runId);
  return { candidate, read, initial: await read() };
}

async function recheckFailedApprovalProof(
  current: PlatformRecoveryContext,
  proof: NonNullable<Awaited<ReturnType<typeof beginFailedApprovalProof>>>,
) {
  if (
    canonicalJson(requireFailedApprovalPlan(current)) !==
      canonicalJson(proof.candidate) ||
    canonicalJson(current.intent.approvalWaitFailure ?? null) !==
      canonicalJson(proof.initial) ||
    canonicalJson(await proof.read()) !== canonicalJson(proof.initial)
  )
    throw new Error(
      "Approval-wait proof or pinned executor changed during inspection",
    );
}

function requirePlanReadBoundary(
  context: PlatformRecoveryContext,
  action: RecoveryAction,
) {
  if (action !== "inspect")
    throw new Error(
      "Unapplied saved plans only support independent inspection",
    );
  const candidate = context.failedApprovalPlan ?? context.canceledPlan;
  if (
    candidate === undefined ||
    [context.intent, ...context.recoveryHistory].some((intent) =>
      intent.nativeReceipts.some((entry) => entry.action === "apply"),
    )
  )
    throw new Error("Unapplied saved-plan inspection cannot exclude an apply");
  return candidate;
}

function requireMatchingPlanObservation(
  observed: RecordPlatformRecoveryPlan,
  original: NonNullable<PlatformRecoveryContext["canceledPlan"]>,
  failure: ApprovalWaitFailure | undefined,
) {
  requireFreshObservation(observed.receipt.createdAt);
  if (canonicalJson(observed.receipt.state) !== canonicalJson(original.state))
    throw new Error(
      "OpenTofu lineage or serial changed since the original plan",
    );
  if (
    canonicalJson(observed.approvalWaitFailure ?? null) !==
    canonicalJson(failure ?? null)
  )
    throw new Error(
      "Native Job did not independently prove the exact approval failure",
    );
}

/** A native read-only plan independently observes state without authorizing apply. */
async function settleUnappliedSavedPlan(
  base: string,
  action: RecoveryAction,
  context: PlatformRecoveryContext,
  effects: PlatformRecoveryExecutor,
) {
  const candidate = requirePlanReadBoundary(context, action);
  const { id, workflowRunId } = context.deployment.deployment;
  const runId = z.uuid().parse(workflowRunId);
  const failed = await beginFailedApprovalProof(context, effects);
  const before = failed?.initial;
  const { result, native } = await runNativeRecovery(base, context, effects, {
    action: "plan",
    runId,
  });
  const observation = RecordPlatformRecoveryPlanSchema.parse(result);
  requireMatchingPlanObservation(observation, candidate, before);
  const saved = await recordRecoveryPlan(
    base,
    context.intent.id,
    observation,
    native,
  );
  const current = await deliveryRequest(base, PlatformRecoveryContextSchema);
  if (
    (current.failedApprovalPlan ?? current.canceledPlan)?.fingerprint !==
      candidate.fingerprint ||
    current.deployment.deployment.workflowRunId !== runId ||
    canonicalJson(current.intent.planReceipt) !== canonicalJson(saved)
  )
    throw new Error("Saved-plan recovery evidence changed during inspection");
  if (failed !== undefined) await recheckFailedApprovalProof(current, failed);
  const sourceWorkflow = await effects.closedWorkflow(id, runId);
  const nativeJobs = await effects.nativeJobs(current);
  if (
    !nativeJobs.some((job) => matchesCompletedPlatformJob(job, saved.nativeJob))
  )
    throw new Error(
      "Remote state receipt lacks its exact completed native Job",
    );
  if (
    sourceWorkflow.runId !== runId ||
    (failed !== undefined && sourceWorkflow.status !== "FAILED")
  )
    throw new Error(
      "Original plan's exact source Workflow run is not proved closed",
    );
  requireFreshObservation(saved.createdAt);
  const proof = CompletePlatformRecoverySchema.parse({
    expectedEnvironmentGeneration: current.intent.expectedEnvironmentGeneration,
    snapshotFingerprint: current.intent.snapshotFingerprint,
    observedAt: saved.createdAt,
    sourceWorkflow,
    nativeJobs,
    settlement:
      before === undefined
        ? {
            state: "canceledPlan",
            fingerprint: candidate.fingerprint,
            observedTofuState: saved.state,
          }
        : {
            state: "failedApprovalPlan",
            fingerprint: candidate.fingerprint,
            observedTofuState: saved.state,
            approvalWaitFailure: before,
          },
    proofSummary: `Independent read-only OpenTofu ${saved.stack} plan verified unchanged native lineage and serial ${String(saved.state.serial)} against the unapproved original plan`,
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
  if (
    context.intent.executionSource !== undefined &&
    context.failedApprovalPlan === undefined
  )
    throw new Error(
      "Pinned recovery executor lacks its failed approval-wait target",
    );
  if (
    context.canceledPlan !== undefined ||
    context.failedApprovalPlan !== undefined
  )
    return await settleUnappliedSavedPlan(base, action, context, effects);
  const quiet =
    action === "inspect" && context.expectedSettlements.quiescent !== undefined;
  if (quiet || nativeProofState(context) === "readonly")
    return await settleFromNativeProof(base, action, context, effects);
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
