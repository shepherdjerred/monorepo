import { tofuStackPolicy } from "@shepherdjerred/ops-model/platform-policy.ts";
import { DeliveryError } from "#domain/error.ts";
import { requireScope } from "#infrastructure/auth.ts";
import type { DeliveryContext } from "#infrastructure/delivery-context.ts";
import { platformRecovery } from "./requests.ts";
import { audit, fingerprint, lock } from "#infrastructure/delivery-records.ts";
import type { Principal } from "#shared/contract.ts";
import {
  CompletePlatformRecoverySchema,
  FailPlatformRecoverySchema,
  AdmitPlatformRecoveryApplySchema,
  type CompletePlatformRecovery,
  type AdmitPlatformRecoveryApply,
} from "#shared/platform-recovery-contract.ts";
import { pendingRecovery } from "./ownership.ts";
import { settleRecoveryTarget } from "#infrastructure/recovery-settlement.ts";
import { requireControlPlaneOwner } from "#infrastructure/control-plane/policy.ts";
import { requireNoSelfHostedBarrierHolder } from "#infrastructure/execution/admission.ts";
import { holdPlatformLock } from "#infrastructure/platform/lifecycle.ts";
import { stepStageKey } from "#shared/model/stage-keys.ts";
import {
  requireRecoveryPlanCanApply,
  verifyCanceledPlanSettlement,
} from "./canceled-plan.ts";
import {
  requireUnpinnedRecoveryApply,
  verifyFailedApprovalPlanSettlement,
} from "./failed-approval-plan.ts";
import {
  findIntent,
  intentDetail,
  updateIntentDetail,
} from "#infrastructure/recovery-intents.ts";
import {
  platformIntentView,
  platformRecoveryKinds,
  recordedPlatformJobs,
  recoveryTofuSource,
} from "./context.ts";

/**
 * v1 platform kinds keep their reviewed ownership gates. A model tofu
 * recipe (an ordinary `deploy`) is owned by the reconciled catalog that
 * declared it, as its original apply was.
 */
function requireRecoveryEffectOwner(delivery: DeliveryContext, kind: string) {
  if (kind === "upgrade-control-plane")
    requireControlPlaneOwner(delivery.catalog);
  else if (
    platformRecoveryKinds.has(kind) &&
    delivery.catalog.catalog.platformDeliveryDelegated !== true
  )
    throw new DeliveryError(
      "INVALID",
      "Infrastructure effects remain with the reviewed legacy source owner",
    );
}

async function freshOwnershipProof(
  delivery: DeliveryContext,
  input: AdmitPlatformRecoveryApply,
  intentId: string,
  admitting = false,
) {
  const context = await platformRecovery.call(delivery, intentId, {
    id: "internal-recovery-proof",
    kind: "machine",
    scopes: ["read"],
  });
  if (admitting && context.intent.executionSource !== undefined)
    throw new DeliveryError(
      "FORBIDDEN",
      "Failed approval recovery proof cannot authorize apply",
    );
  if (
    input.expectedEnvironmentGeneration !==
      context.intent.expectedEnvironmentGeneration ||
    input.snapshotFingerprint !== context.intent.snapshotFingerprint ||
    input.sourceWorkflow.workflowId !==
      `delivery/${context.deployment.deployment.id}`
  )
    throw new DeliveryError(
      "CONFLICT",
      "Recovery proof differs from its original Workflow or frozen ownership",
    );
  const timestamp = Date.parse(input.observedAt);
  if (timestamp < Date.now() - 60_000 || timestamp > Date.now() + 5000)
    throw new DeliveryError(
      "CONFLICT",
      "Recovery proof must complete within sixty seconds",
    );
  const previous = await delivery.database.recoveryIntent.findMany({
    where: { deploymentId: context.intent.deploymentId, kind: "platform" },
  });
  const jobs = [
    ...recordedPlatformJobs(context.deployment),
    ...previous.flatMap((row) =>
      platformIntentView(row).nativeReceipts.map((entry) => entry.receipt),
    ),
  ];
  const currentApply = context.intent.nativeReceipts.find(
    (entry) => entry.action === "apply",
  )?.receipt;
  if (admitting && currentApply === undefined)
    throw new DeliveryError(
      "CONFLICT",
      "Recovery apply must checkpoint its exact native producer before admission",
    );
  for (const job of jobs.filter(
    (candidate) => !admitting || candidate.uid !== currentApply?.uid,
  ))
    if (
      !input.nativeJobs.some(
        (observed) =>
          observed.uid === job.uid &&
          observed.specFingerprint === job.specFingerprint &&
          observed.name === job.name &&
          observed.requestId === job.requestId &&
          (observed.status !== "Deleted" || observed.podsAbsent),
      )
    )
      throw new DeliveryError(
        "CONFLICT",
        "Every original and recovery native Job identity must be independently settled; absence alone is not no-effect proof",
      );
  return context;
}

export async function admitPlatformRecoveryApply(
  this: DeliveryContext,
  ...args: [string, AdmitPlatformRecoveryApply, Principal]
) {
  const [id, raw, actor] = args;
  requireScope(actor, "execute");
  const input = AdmitPlatformRecoveryApplySchema.parse(raw);
  const context = await freshOwnershipProof(this, input, id, true);
  return this.database.$transaction(async (tx) => {
    const { intent, stored, row, global } = await pendingRecovery(tx, id);
    requireRecoveryEffectOwner(this, row.kind);
    if (
      fingerprint(intent.nativeReceipts) !==
      fingerprint(context.intent.nativeReceipts)
    )
      throw new DeliveryError(
        "CONFLICT",
        "Recovery native checkpoints changed after inspection",
      );
    const source = await recoveryTofuSource(tx, row);
    if (row.status === "canceled")
      await requireRecoveryPlanCanApply(tx, row.id, stored);
    requireUnpinnedRecoveryApply(intent);
    if (source !== null) {
      if (
        intent.planReceipt === null ||
        intent.planFingerprint !== input.planFingerprint ||
        Date.parse(intent.planReceipt.expiresAt) <= Date.now()
      )
        throw new DeliveryError(
          "CONFLICT",
          "Recovery apply requires its exact unexpired saved plan",
        );
      const mode = tofuStackPolicy(source.stack).mode;
      if (!["automatic", "reviewed-plan"].includes(mode))
        throw new DeliveryError(
          "INVALID",
          "This stack remains outside orchestrated recovery apply policy",
        );
      if (
        mode === "reviewed-plan" &&
        (intent.planApproval?.decision !== "approved" ||
          intent.planApproval.planFingerprint !== intent.planFingerprint)
      )
        throw new DeliveryError(
          "FORBIDDEN",
          "Recovery apply requires human approval of the exact saved plan",
        );
    }
    const alreadyAdmitted = intentDetail(stored)["applyAdmittedAt"] != null;
    if (global === null) {
      await requireNoSelfHostedBarrierHolder(tx, row.id);
    }
    await holdPlatformLock(tx, row.id, alreadyAdmitted);
    const admitted = alreadyAdmitted
      ? intent
      : platformIntentView(
          await updateIntentDetail(tx, id, {
            applyAdmittedAt: input.observedAt,
          }),
        );
    await audit(tx, actor, {
      action: "platform.recovery_apply_admitted",
      entityId: id,
      requestId: id,
      metadata: {
        observedAt: input.observedAt,
        planFingerprint: input.planFingerprint ?? null,
      },
    });
    return admitted;
  });
}

export async function completePlatformRecovery(
  this: DeliveryContext,
  ...args: [string, CompletePlatformRecovery, Principal]
) {
  const [id, raw, actor] = args;
  requireScope(actor, "execute");
  const input = CompletePlatformRecoverySchema.parse(raw);
  const existing = await findIntent(this.database, id, "platform");
  if (existing.status !== "pending") {
    if (
      existing.status !== "succeeded" ||
      existing.resultFingerprint !== fingerprint(input)
    )
      throw new DeliveryError("CONFLICT", "Recovery result is immutable");
    return platformIntentView(existing);
  }
  const context = await freshOwnershipProof(this, input, id);
  const expected = recoverySettlementFingerprint(
    context,
    input.settlement.state,
  );
  if (expected === undefined || expected !== input.settlement.fingerprint)
    throw new DeliveryError(
      "CONFLICT",
      "Recovery target does not match an exact frozen allowed settlement",
    );
  requireObservedApply(context.deployment, input);
  return this.database.$transaction(async (tx) => {
    const { intent, row, env, stored } = await pendingRecovery(tx, id);
    if (
      fingerprint(intent.nativeReceipts) !==
      fingerprint(context.intent.nativeReceipts)
    )
      throw new DeliveryError(
        "CONFLICT",
        "Recovery native checkpoints changed after inspection",
      );
    await verifyCanceledPlanSettlement(tx, row.id, stored, input);
    await verifyFailedApprovalPlanSettlement(tx, intent, stored, input);
    await settleRecoveryTarget(tx, {
      deploymentId: row.id,
      environmentId: env.id,
      expectedGeneration: env.generation,
    });
    const result = await tx.recoveryIntent.update({
      where: { id },
      data: {
        status: "succeeded",
        finishedAt: new Date(),
        resultFingerprint: fingerprint(input),
        message: input.proofSummary,
      },
    });
    await audit(tx, actor, {
      action: "platform.recovery_completed",
      entityId: id,
      requestId: id,
      metadata: { proof: input },
    });
    return platformIntentView(result);
  });
}

function recoverySettlementFingerprint(
  context: Awaited<ReturnType<typeof platformRecovery>>,
  state: CompletePlatformRecovery["settlement"]["state"],
) {
  if (state === "canceledPlan") return context.canceledPlan?.fingerprint;
  if (state === "failedApprovalPlan")
    return context.failedApprovalPlan?.fingerprint;
  return context.expectedSettlements[state];
}

/**
 * A quiet settlement needs the apply itself seen finished: a recorded apply
 * stage whose native Job was not observed may still be changing the stack.
 */
function requireObservedApply(
  detail: Awaited<ReturnType<typeof platformRecovery>>["deployment"],
  input: CompletePlatformRecovery,
) {
  const apply = detail.stages.find(
    (stage) => stage.key === stepStageKey("step", "apply"),
  );
  if (
    apply !== undefined &&
    input.settlement.state === "quiescent" &&
    !input.nativeJobs.some(
      (job) =>
        job.name === apply.operationId &&
        job.requestId === detail.deployment.id,
    )
  )
    throw new DeliveryError(
      "CONFLICT",
      "The apply Job was not independently observed finished; keep ownership",
    );
}
export async function failPlatformRecovery(
  this: DeliveryContext,
  ...args: [string, string, Principal]
) {
  const [id, message, actor] = args;
  requireScope(actor, "execute");
  const input = FailPlatformRecoverySchema.parse({ message });
  return this.database.$transaction(async (tx) => {
    await lock(tx, `platform-recovery:${id}`);
    const row = await findIntent(tx, id, "platform");
    if (row.status !== "pending") {
      if (
        row.status !== "failed" ||
        row.resultFingerprint !== fingerprint(input)
      )
        throw new DeliveryError("CONFLICT", "Recovery result is immutable");
      return platformIntentView(row);
    }
    const result = await tx.recoveryIntent.update({
      where: { id },
      data: {
        status: "failed",
        message,
        finishedAt: new Date(),
        resultFingerprint: fingerprint(input),
      },
    });
    await audit(tx, actor, {
      action: "platform.recovery_failed",
      entityId: id,
      requestId: id,
      metadata: input,
    });
    return platformIntentView(result);
  });
}
